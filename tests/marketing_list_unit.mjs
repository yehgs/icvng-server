// Run: node tests/marketing_list_unit.mjs      (no database, no network)
//
// Spreadsheet import → qualification: parsing (xlsx / csv / tsv / txt, header detection, hyperlink cells),
// every rejection reason, duplicates, suppression, DNS verdicts (injected resolver), file safety limits,
// and the Christmas logo in the e-mail header.
process.env.MARKETING_MX_CHECK = "false";
import assert from "assert/strict";
import ExcelJS from "exceljs";
const q = await import("../services/marketing/listQualify.js");
const { buildMarketingEmailHtml, CHRISTMAS_LOGO_PATH } = await import("../services/marketing/template.js");

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log("  ✓", name); };

// ── format ──
await t("strict syntax accepts normal addresses and rejects malformed ones", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.com", "x_y@exämple.com".replace("ä", "a")]) assert.equal(q.isWellFormedEmail(ok), true, ok);
  for (const bad of ["", "plain", "a@b", "a@@b.com", "a b@c.com", ".a@b.com", "a..b@c.com", "a@-b.com", "a@b..com", "a@b.c", "a@b.123", "@b.com", "a@b.com.", `${"x".repeat(65)}@b.com`])
    assert.equal(q.isWellFormedEmail(bad), false, bad);
});
await t("static classification: typo, disposable, role", () => {
  assert.equal(q.classifyStatic("bob@gmial.com"), "TYPO_DOMAIN");
  assert.equal(q.classifyStatic("bob@mailinator.com"), "DISPOSABLE");
  assert.equal(q.classifyStatic("noreply@shop.com"), "ROLE_ADDRESS");
  assert.equal(q.classifyStatic("info@shop.com"), null); // business mailboxes are fine (BTB)
  assert.equal(q.classifyStatic("nope"), "INVALID_FORMAT");
});

// ── parsing ──
await t("csv with header: Email + First/Last name, BOM, quotes", async () => {
  const csv = "﻿First Name,Last Name,E-mail\nAma,Mensah,ama@x.com\n\"Kofi, Jr\",Ade,kofi@x.com\n,,\n";
  const rows = await q.parseSpreadsheet(Buffer.from(csv), "list.csv");
  assert.deepEqual(rows.map((r) => [r.email, r.name]), [["ama@x.com", "Ama Mensah"], ["kofi@x.com", "Kofi, Jr Ade"]]);
});
await t("semicolon csv and tsv", async () => {
  assert.equal((await q.parseSpreadsheet(Buffer.from("name;email\nA;a@x.com\n"), "a.csv"))[0].email, "a@x.com");
  assert.equal((await q.parseSpreadsheet(Buffer.from("name\temail\nA\ta@x.com\n"), "a.tsv"))[0].email, "a@x.com");
});
await t("headerless sheet: finds the e-mail column and a name", async () => {
  const rows = await q.parseSpreadsheet(Buffer.from("Ama,ama@x.com,0801234\nKofi,kofi@x.com,0809999\n"), "plain.csv");
  assert.deepEqual(rows.map((r) => [r.email, r.name]), [["ama@x.com", "Ama"], ["kofi@x.com", "Kofi"]]);
});
await t("txt: one address per line", async () => {
  const rows = await q.parseSpreadsheet(Buffer.from("a@x.com\nb@x.com\n\n"), "emails.txt");
  assert.deepEqual(rows.filter((r) => r.email).map((r) => r.email), ["a@x.com", "b@x.com"]);
});
await t("xlsx: second sheet, hyperlink cell, header not on first row", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Notes").addRow(["nothing here"]);
  const ws = wb.addWorksheet("Customers");
  ws.addRow(["Our customers 2026"]);
  ws.addRow(["Name", "Email"]);
  ws.addRow(["Ama", "ama@x.com"]);
  ws.addRow(["Kofi", { text: "kofi@x.com", hyperlink: "mailto:kofi@x.com" }]);
  ws.addRow(["Fatou", { formula: "LOWER(\"FATOU@X.COM\")", result: "fatou@x.com" }]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const rows = await q.parseSpreadsheet(buf, "customers.xlsx");
  assert.deepEqual(rows.map((r) => r.email), ["ama@x.com", "kofi@x.com", "fatou@x.com"]);
  assert.deepEqual(rows.map((r) => r.row), [3, 4, 5]);
});
await t("file safety: empty, wrong type, legacy .xls/.ods, fake xlsx, no emails, too many rows, too large", async () => {
  const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code; } };
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.alloc(0), "a.csv")), "BAD_FILE");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("x"), "a.pdf")), "UNSUPPORTED_TYPE");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("x"), "a.xls")), "UNSUPPORTED_TYPE");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("x"), "a.ods")), "UNSUPPORTED_TYPE");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("<html>"), "a.xlsx")), "UNSUPPORTED_TYPE");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("just,words\nno,mail\n"), "a.csv")), "NO_EMAILS");
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.alloc(q.MAX_FILE_BYTES + 1, 97), "a.csv")), "FILE_TOO_LARGE");
  process.env.MARKETING_LIST_MAX_ROWS = "3";
  assert.equal(await code(() => q.parseSpreadsheet(Buffer.from("email\na@x.com\nb@x.com\nc@x.com\nd@x.com\n"), "a.csv")), "TOO_MANY_ROWS");
  delete process.env.MARKETING_LIST_MAX_ROWS;
});

// ── qualification ──
const none = async () => new Set();
await t("qualifies the good, records every reason for the rest, de-duplicates case-insensitively", async () => {
  const rows = [
    { row: 2, email: "Ama@X.com", name: "Ama" },        // ok (lower-cased)
    { row: 3, email: "ama@x.com", name: "Ama again" },  // DUPLICATE
    { row: 4, email: "kofi@gmial.com", name: "" },      // TYPO_DOMAIN
    { row: 5, email: "temp@mailinator.com", name: "" }, // DISPOSABLE
    { row: 6, email: "no-reply@x.com", name: "" },      // ROLE_ADDRESS
    { row: 7, email: "not an email", name: "" },        // INVALID_FORMAT
    { row: 8, email: "gone@x.com", name: "" },          // SUPPRESSED
    { row: 9, email: "mailto:fatou@x.com.", name: "" }, // cleaned → ok
    { row: 10, email: "", name: "empty" },              // INVALID_FORMAT
  ];
  const { entries, stats } = await q.qualifyRows(rows, { countryCode: "NG", mxCheck: false, findSuppressed: async () => new Set(["gone@x.com"]) });
  const by = Object.fromEntries(entries.map((e) => [e.row, `${e.status}:${e.reason}`]));
  assert.deepEqual(by, { 2: "QUALIFIED:", 3: "REJECTED:DUPLICATE", 4: "REJECTED:TYPO_DOMAIN", 5: "REJECTED:DISPOSABLE", 6: "REJECTED:ROLE_ADDRESS", 7: "REJECTED:INVALID_FORMAT", 8: "REJECTED:SUPPRESSED", 9: "QUALIFIED:", 10: "REJECTED:INVALID_FORMAT" });
  assert.equal(entries[0].email, "ama@x.com");
  assert.equal(stats.rows, 9); assert.equal(stats.qualified, 2); assert.equal(stats.rejected, 7);
  assert.deepEqual(stats.byReason, { INVALID_FORMAT: 2, DUPLICATE: 1, TYPO_DOMAIN: 1, DISPOSABLE: 1, ROLE_ADDRESS: 1, NO_MAIL_SERVER: 0, SUPPRESSED: 1 });
});
await t("suppression lookup is asked only about addresses that passed the other checks, in the campaign's country", async () => {
  let asked;
  await q.qualifyRows([{ row: 1, email: "ok@x.com" }, { row: 2, email: "bad" }], { countryCode: "TG", mxCheck: false, findSuppressed: async (cc, emails) => { asked = [cc, emails]; return new Set(); } });
  assert.deepEqual(asked, ["TG", ["ok@x.com"]]);
});
await t("DNS: no MX but A record is deliverable; NXDOMAIN rejected; timeouts never reject; verdicts are cached", async () => {
  q.clearMxCache();
  const calls = [];
  const resolver = {
    resolveMx: async (d) => { calls.push(d); if (d === "mx.com") return [{ exchange: "m", priority: 1 }]; if (d === "a-only.com") { throw Object.assign(new Error(), { code: "ENODATA" }); } if (d === "slow.com") throw Object.assign(new Error(), { code: "ETIMEOUT" }); throw Object.assign(new Error(), { code: "ENOTFOUND" }); },
    resolve4: async (d) => { if (d === "a-only.com") return ["1.2.3.4"]; throw Object.assign(new Error(), { code: "ENOTFOUND" }); },
  };
  const rows = ["a@mx.com", "b@mx.com", "c@a-only.com", "d@slow.com", "e@dead-domain.com"].map((email, i) => ({ row: i + 1, email }));
  const { entries } = await q.qualifyRows(rows, { countryCode: "NG", mxCheck: true, resolver, findSuppressed: none });
  assert.deepEqual(entries.map((e) => e.reason), ["", "", "", "", "NO_MAIL_SERVER"]);
  assert.equal(calls.filter((d) => d === "mx.com").length, 1, "one lookup per domain");
});

// ── e-mail header ──
const base = { subject: "Hi", language: "en", template: { headline: "Merry", body: "Hello", accentColor: "#185B42" } };
await t("Christmas e-mails carry the Santa-hat logo from the storefront domain; normal e-mails do not", () => {
  const xmas = buildMarketingEmailHtml({ countryCode: "NG", campaign: { ...base, occasion: "CHRISTMAS" }, recipient: { name: "Ama" } });
  assert.match(xmas, new RegExp(`<img src="https://[^"/]+${CHRISTMAS_LOGO_PATH.replace(/[/.]/g, "\\$&")}"`));
  const plain = buildMarketingEmailHtml({ countryCode: "NG", campaign: { ...base, occasion: "NONE" }, recipient: { name: "Ama" } });
  assert.doesNotMatch(plain, /i-coffee-xmas-logo/);
  assert.match(plain, /&#9749;/);
  const legacy = buildMarketingEmailHtml({ countryCode: "NG", campaign: base, recipient: {} });
  assert.doesNotMatch(legacy, /i-coffee-xmas-logo/);
});

console.log(`\n${passed} marketing-list unit tests passed`);
