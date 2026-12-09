// server/services/marketing/listQualify.js
//
// Turn an uploaded spreadsheet into a QUALIFIED e-mail list.
//
//   parseSpreadsheet(buffer, fileName) → [{ row, email, name }]       (xlsx / xlsm / csv / tsv / txt)
//   qualifyRows(rows, { countryCode, mxCheck }) → { entries, stats }
//
// An address is QUALIFIED only when ALL of these pass (first failure is the recorded reason):
//   INVALID_FORMAT  – not a well-formed address (strict syntax, length limits)
//   DUPLICATE       – already seen earlier in the same file
//   TYPO_DOMAIN     – a well-known misspelling (gmial.com, hotmial.com …)
//   DISPOSABLE      – throw-away inbox providers (mailinator, yopmail …)
//   ROLE_ADDRESS    – system mailboxes that never read mail (noreply, mailer-daemon …)
//   NO_MAIL_SERVER  – the domain has no MX / A record (DNS lookup; transient DNS errors do NOT reject)
//   SUPPRESSED      – unsubscribed / bounced / complained in THIS country (never mail them again)
//
// Pure where possible; DNS and the suppression lookup are injectable so tests need no network.
import dns from "dns/promises";
import { parse as parseCsv } from "csv-parse/sync";
import SuppressionModel from "../../models/marketing-suppression.model.js";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = () => Number(process.env.MARKETING_LIST_MAX_ROWS) || 50000;
export const ALLOWED_EXTENSIONS = [".xlsx", ".xlsm", ".csv", ".tsv", ".txt"];

export const REJECT_REASONS = ["INVALID_FORMAT", "DUPLICATE", "TYPO_DOMAIN", "DISPOSABLE", "ROLE_ADDRESS", "NO_MAIL_SERVER", "SUPPRESSED"];

// ── strict syntax ────────────────────────────────────────────────────────────
const LOCAL_RX = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const LABEL_RX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
export function isWellFormedEmail(email) {
  if (typeof email !== "string" || email.length < 6 || email.length > 254) return false;
  const at = email.lastIndexOf("@");
  if (at < 1 || email.indexOf("@") !== at) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_RX.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL_RX.test(l))) return false;
  return /^[a-z]{2,24}$/i.test(labels[labels.length - 1]) || /^xn--[a-z0-9-]{2,20}$/i.test(labels[labels.length - 1]);
}

const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "guerrillamail.org", "sharklasers.com", "10minutemail.com", "10minutemail.net",
  "tempmail.com", "temp-mail.org", "temp-mail.io", "yopmail.com", "yopmail.net", "trashmail.com", "trashmail.net", "getnada.com", "nada.email",
  "throwawaymail.com", "maildrop.cc", "dispostable.com", "fakeinbox.com", "mohmal.com", "tempmailo.com", "emailondeck.com", "mintemail.com",
  "spamgourmet.com", "mailnesia.com", "moakt.com", "burnermail.io", "tempr.email", "discard.email", "mailcatch.com", "inboxkitten.com",
]);
const TYPO_DOMAINS = new Set([
  "gmial.com", "gmai.com", "gamil.com", "gmil.com", "gmail.con", "gmail.cm", "gmail.co", "gmaill.com", "gmal.com", "gmeil.com", "gnail.com",
  "hotmial.com", "hotmai.com", "hotmal.com", "hotmail.con", "hotmail.cm", "hotamil.com", "yaho.com", "yahooo.com", "yahoo.con", "yahoo.cm",
  "yhoo.com", "outlok.com", "outloook.com", "outlook.con", "iclod.com", "icloud.con",
]);
const ROLE_LOCALS = new Set([
  "noreply", "no-reply", "donotreply", "do-not-reply", "no_reply", "do_not_reply", "mailer-daemon", "mailerdaemon", "postmaster",
  "abuse", "bounce", "bounces", "root", "nobody", "daemon", "spam", "unsubscribe",
]);
const extraBlocked = () => new Set(String(process.env.MARKETING_BLOCKED_DOMAINS || "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean));

export const classifyStatic = (email) => {
  if (!isWellFormedEmail(email)) return "INVALID_FORMAT";
  const [local, domain] = [email.slice(0, email.lastIndexOf("@")), email.slice(email.lastIndexOf("@") + 1)];
  if (TYPO_DOMAINS.has(domain)) return "TYPO_DOMAIN";
  if (DISPOSABLE.has(domain) || extraBlocked().has(domain)) return "DISPOSABLE";
  if (ROLE_LOCALS.has(local)) return "ROLE_ADDRESS";
  return null;
};

// ── DNS (cached, bounded, transient errors never reject) ─────────────────────
const mxCache = new Map(); // domain → { ok, at }
const MX_TTL = 6 * 3600 * 1000;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })), ms))]);
export async function domainCanReceiveMail(domain, resolver = dns) {
  const hit = mxCache.get(domain);
  if (hit && Date.now() - hit.at < MX_TTL) return hit.ok;
  let ok = true;
  try {
    const mx = await withTimeout(resolver.resolveMx(domain), 4000);
    ok = Array.isArray(mx) && mx.length > 0;
    if (!ok) throw Object.assign(new Error("no mx"), { code: "ENODATA" });
  } catch (e) {
    if (e.code === "ENOTFOUND") ok = false;
    else if (e.code === "ENODATA") {
      // no MX → mail can still be delivered to the A/AAAA host (RFC 5321 implicit MX)
      try {
        const a = await withTimeout(resolver.resolve4(domain), 4000);
        ok = Array.isArray(a) && a.length > 0;
      } catch (e2) {
        ok = !["ENOTFOUND", "ENODATA"].includes(e2.code); // transient (timeout / SERVFAIL) → give benefit of the doubt
      }
    } else ok = true; // ETIMEOUT, ESERVFAIL, ECONNREFUSED … → unknown, do not punish the address
  }
  mxCache.set(domain, { ok, at: Date.now() });
  return ok;
}
export const clearMxCache = () => mxCache.clear();

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ── parsing ──────────────────────────────────────────────────────────────────
const EMAIL_FIND = /[^\s,;<>()"'\[\]]+@[^\s,;<>()"'\[\]]+/g;
const norm = (s) => String(s ?? "").trim();
const cellText = (v) => {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v.text) return norm(v.text);                 // exceljs hyperlink cell
    if (v.result != null) return norm(v.result);     // formula
    if (v.richText) return norm(v.richText.map((r) => r.text).join(""));
    if (v.hyperlink) return norm(String(v.hyperlink).replace(/^mailto:/i, ""));
    return "";
  }
  return norm(v);
};

/** matrix (array of arrays of strings) → [{row,email,name}] with header detection. */
export function rowsFromMatrix(matrix) {
  const rows = matrix.map((r) => r.map(cellText));
  const isEmailHeader = (h) => /^(e-?mail|email address|e-?mail id|mail|emails?)$/i.test(h.trim());
  let headerIdx = -1, emailCol = -1;
  for (let i = 0; i < Math.min(rows.length, 10) && headerIdx < 0; i++) {
    const c = rows[i].findIndex(isEmailHeader);
    if (c >= 0) { headerIdx = i; emailCol = c; }
  }
  const out = [];
  if (headerIdx >= 0) {
    const header = rows[headerIdx].map((h) => h.toLowerCase());
    const col = (rx) => header.findIndex((h) => rx.test(h));
    const nameCol = col(/^(full ?name|name|customer( name)?|contact( name)?)$/);
    const firstCol = col(/^(first ?name|firstname|given name)$/);
    const lastCol = col(/^(last ?name|lastname|surname|family name)$/);
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      const email = r[emailCol] || "";
      if (!email && r.every((c) => !c)) continue;
      const name = nameCol >= 0 ? r[nameCol] : [firstCol >= 0 ? r[firstCol] : "", lastCol >= 0 ? r[lastCol] : ""].filter(Boolean).join(" ");
      out.push({ row: i + 1, email, name: name || "" });
    }
    return out;
  }
  // No header: use the column that holds the most e-mail-looking cells; first non-email text cell on the row = name.
  const counts = new Map();
  rows.forEach((r) => r.forEach((c, ci) => { if (c.includes("@")) counts.set(ci, (counts.get(ci) || 0) + 1); }));
  if (!counts.size) return [];
  emailCol = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  rows.forEach((r, i) => {
    const email = r[emailCol] || "";
    if (!email && r.every((c) => !c)) return;
    const name = r.find((c, ci) => ci !== emailCol && c && !c.includes("@") && !/^[\d\s+()-]+$/.test(c)) || "";
    out.push({ row: i + 1, email, name });
  });
  return out;
}

export class ListFileError extends Error {
  constructor(message, status = 400, code = "BAD_FILE") { super(message); this.status = status; this.code = code; }
}

const extOf = (name) => { const m = /\.[a-z0-9]+$/i.exec(String(name || "")); return m ? m[0].toLowerCase() : ""; };

export async function parseSpreadsheet(buffer, fileName) {
  if (!buffer?.length) throw new ListFileError("The file is empty.");
  if (buffer.length > MAX_FILE_BYTES) throw new ListFileError(`The file is larger than ${Math.round(MAX_FILE_BYTES / 1048576)} MB.`, 413, "FILE_TOO_LARGE");
  const ext = extOf(fileName);
  if (ext === ".xls" || ext === ".ods") throw new ListFileError("Old .xls / .ods files are not supported — please save the sheet as .xlsx or .csv and upload that.", 415, "UNSUPPORTED_TYPE");
  if (!ALLOWED_EXTENSIONS.includes(ext)) throw new ListFileError("Upload a spreadsheet: .xlsx, .csv, .tsv or .txt.", 415, "UNSUPPORTED_TYPE");

  let matrix;
  if (ext === ".xlsx" || ext === ".xlsm") {
    if (!(buffer[0] === 0x50 && buffer[1] === 0x4b)) throw new ListFileError("This file is not a valid .xlsx workbook.", 415, "UNSUPPORTED_TYPE");
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buffer); } catch { throw new ListFileError("This workbook could not be read. Re-save it as .xlsx or .csv and try again."); }
    // Use the first sheet that actually contains an e-mail address
    for (const ws of wb.worksheets) {
      const m = [];
      ws.eachRow({ includeEmpty: true }, (row, n) => {
        const cells = [];
        row.eachCell({ includeEmpty: true }, (cell, c) => { cells[c - 1] = cell.value; });
        m[n - 1] = Array.from(cells, (v) => (v === undefined ? "" : v));
      });
      const dense = Array.from(m, (r) => r || []);
      if (dense.some((r) => r.some((c) => cellText(c).includes("@")))) { matrix = dense; break; }
    }
    if (!matrix) matrix = [];
  } else {
    let text = buffer.toString("utf8").replace(/^﻿/, "");
    if (ext === ".txt" && !/[,;\t]/.test(text)) {
      matrix = text.split(/\r?\n/).map((l) => [l.trim()]);       // one address per line
    } else {
      const delimiter = ext === ".tsv" ? "\t" : (text.split("\n", 1)[0].split(";").length > text.split("\n", 1)[0].split(",").length ? ";" : ",");
      try { matrix = parseCsv(text, { delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, bom: true }); }
      catch { throw new ListFileError("This CSV could not be read — check that it is a plain comma-separated file."); }
    }
  }
  const rows = rowsFromMatrix(matrix);
  if (!rows.length) throw new ListFileError("No e-mail addresses were found in this file. Put them in a column headed \"Email\".", 422, "NO_EMAILS");
  if (rows.length > MAX_ROWS()) throw new ListFileError(`This file has ${rows.length} rows; the limit is ${MAX_ROWS()}. Split it into smaller files.`, 413, "TOO_MANY_ROWS");
  return rows;
}

// ── qualification ────────────────────────────────────────────────────────────
/**
 * @param {Array<{row:number,email:string,name:string}>} rows
 * @param {object} o
 * @param {string} o.countryCode
 * @param {boolean} [o.mxCheck]        default: env MARKETING_MX_CHECK !== "false"
 * @param {object}  [o.resolver]       DNS resolver (tests)
 * @param {(countryCode:string, emails:string[])=>Promise<Set<string>>} [o.findSuppressed]
 */
export async function qualifyRows(rows, { countryCode, mxCheck, resolver = dns, findSuppressed } = {}) {
  const doMx = mxCheck ?? process.env.MARKETING_MX_CHECK !== "false";
  const entries = [];
  const seen = new Set();
  for (const r of rows) {
    const email = String(r.email || "").trim().toLowerCase().replace(/^mailto:/, "").replace(/[.,;]+$/, "");
    const name = String(r.name || "").trim().slice(0, 120);
    let reason = classifyStatic(email);
    if (!reason) { if (seen.has(email)) reason = "DUPLICATE"; else seen.add(email); }
    entries.push({ row: r.row, email, name, status: reason ? "REJECTED" : "QUALIFIED", reason: reason || "" });
  }

  const candidates = entries.filter((e) => e.status === "QUALIFIED");
  if (candidates.length) {
    const lookup = findSuppressed || (async (cc, emails) => {
      const out = new Set();
      for (let i = 0; i < emails.length; i += 1000) {
        const rowsS = await SuppressionModel.find({ countryCode: cc, email: { $in: emails.slice(i, i + 1000) } }).select("email").lean();
        rowsS.forEach((s) => out.add(s.email));
      }
      return out;
    });
    const suppressed = await lookup(countryCode, candidates.map((e) => e.email));
    for (const e of candidates) if (suppressed.has(e.email)) { e.status = "REJECTED"; e.reason = "SUPPRESSED"; }
  }
  if (doMx) {
    const stillOk = entries.filter((e) => e.status === "QUALIFIED");
    const domains = [...new Set(stillOk.map((e) => e.email.slice(e.email.lastIndexOf("@") + 1)))];
    const verdict = new Map();
    await mapLimit(domains, 20, async (d) => { verdict.set(d, await domainCanReceiveMail(d, resolver)); });
    for (const e of stillOk) if (!verdict.get(e.email.slice(e.email.lastIndexOf("@") + 1))) { e.status = "REJECTED"; e.reason = "NO_MAIL_SERVER"; }
  }

  const stats = { rows: entries.length, qualified: 0, rejected: 0, byReason: Object.fromEntries(REJECT_REASONS.map((k) => [k, 0])) };
  for (const e of entries) {
    if (e.status === "QUALIFIED") stats.qualified++;
    else { stats.rejected++; stats.byReason[e.reason]++; }
  }
  return { entries, stats };
}
