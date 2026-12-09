// server/controllers/marketingList.controller.js
//
// Imported e-mail lists for marketing campaigns.
//   POST   /api/marketing/admin/lists/import      multipart: file, name?, description?, countryCode? (global admins only)
//   GET    /api/marketing/admin/lists             paginated, country-filtered
//   GET    /api/marketing/admin/lists/:id         summary + import history + every campaign that used it
//   GET    /api/marketing/admin/lists/:id/entries qualified / rejected rows (with reasons)
//   GET    /api/marketing/admin/lists/:id/export  CSV (QUALIFIED | REJECTED | ALL)
//   PATCH  /api/marketing/admin/lists/:id         rename / describe / archive / restore
//   DELETE /api/marketing/admin/lists/:id         only while no campaign has ever used it (otherwise: archive)
//
// Territory is decided by utils/featureScope.js exactly like the campaigns themselves: IT/Director pick a
// country, everyone else is confined to theirs; another market's list is a 404, never a 403 that confirms it exists.
import mongoose from "mongoose";
import multer from "multer";
import { stringify } from "csv-stringify/sync";
import MarketingListModel from "../models/marketing-list.model.js";
import MarketingListEntryModel from "../models/marketing-list-entry.model.js";
import MarketingEmailModel from "../models/marketing-email.model.js";
import { resolveFeatureScope, featureCountryFilter, resolveCreateCountry } from "../utils/featureScope.js";
import { sanitizeText } from "../utils/campaignValidation.js";
import { logActivity } from "../utils/activityLogger.js";
import { parseSpreadsheet, qualifyRows, ListFileError, MAX_FILE_BYTES, REJECT_REASONS } from "../services/marketing/listQualify.js";

const ok = (res, data, extra = {}) => res.json({ success: true, error: false, data, ...extra });
const fail = (res, status, message, extra = {}) => res.status(status).json({ success: false, error: true, message, ...extra });
const isId = (v) => mongoose.Types.ObjectId.isValid(v);
const MAX_STORED_REJECTS = 20000;

export const uploadListFile = (req, res, next) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } }).single("file")(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return fail(res, 413, `The file is larger than ${Math.round(MAX_FILE_BYTES / 1048576)} MB.`, { code: "FILE_TOO_LARGE" });
    return fail(res, 400, "Upload one spreadsheet file in the \"file\" field.");
  });

function scopeOr403(req, res) {
  const scope = resolveFeatureScope(req.user);
  if (scope.denied) { fail(res, 403, "Admin access required"); return null; }
  return scope;
}
async function loadList(req, res, id) {
  if (!isId(id)) { fail(res, 404, "List not found"); return null; }
  const scope = scopeOr403(req, res);
  if (!scope) return null;
  const doc = await MarketingListModel.findOne({ _id: id, ...featureCountryFilter(scope) });
  if (!doc) { fail(res, 404, "List not found"); return null; }
  return { doc, scope };
}
const hist = (doc, req, action, note = "") => {
  doc.history.push({ at: new Date(), by: req.user._id, byName: req.user.name || req.user.email, action, note });
  if (doc.history.length > 100) doc.history.splice(0, doc.history.length - 100);
};
const audit = (req, action, description, doc) =>
  logActivity({ userId: req.user._id, action, description, resourceType: "MarketingList", resourceId: doc?._id, resourceName: doc?.name || "", req }).catch(() => {});
// Spreadsheet formula injection: a cell starting with = + - @ would execute when the CSV is opened in Excel.
const safeCell = (v) => { const s = String(v ?? ""); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };

export const importList = async (req, res) => {
  try {
    const scope = scopeOr403(req, res);
    if (!scope) return;
    const { countryCode, error } = resolveCreateCountry(scope, req.body?.countryCode || undefined);
    if (error) return fail(res, error.status, error.message);
    if (!req.file) return fail(res, 400, "Choose a spreadsheet (.xlsx, .csv, .tsv or .txt) to upload.");

    const fileName = String(req.file.originalname || "list").replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 120) || "list";
    const rows = await parseSpreadsheet(req.file.buffer, fileName);
    const { entries, stats } = await qualifyRows(rows, { countryCode });

    const report = {
      stats,
      sampleRejected: entries.filter((e) => e.status === "REJECTED").slice(0, 50).map(({ row, email, reason }) => ({ row, email: email.slice(0, 120), reason })),
    };
    if (!stats.qualified) return fail(res, 422, "None of the addresses in this file qualified for a campaign.", { code: "NOTHING_QUALIFIED", report });

    const name = sanitizeText(req.body?.name, 120) || fileName.replace(/\.[a-z0-9]+$/i, "");
    const doc = new MarketingListModel({
      countryCode, name, description: sanitizeText(req.body?.description, 300), fileName,
      fileType: (/\.[a-z0-9]+$/i.exec(fileName)?.[0] || "").slice(1).toLowerCase(),
      stats, createdBy: req.user._id,
    });
    hist(doc, req, "IMPORTED", `${stats.rows} rows → ${stats.qualified} qualified, ${stats.rejected} rejected`);
    await doc.save();

    const toStore = [];
    let rejects = 0;
    for (const e of entries) {
      if (e.status === "REJECTED" && ++rejects > MAX_STORED_REJECTS) continue;
      toStore.push({ listId: doc._id, countryCode, row: e.row, email: e.email.slice(0, 254), name: e.name, status: e.status, reason: e.reason });
    }
    try {
      for (let i = 0; i < toStore.length; i += 1000) await MarketingListEntryModel.insertMany(toStore.slice(i, i + 1000), { ordered: false });
    } catch (e) {
      await MarketingListEntryModel.deleteMany({ listId: doc._id });
      await MarketingListModel.deleteOne({ _id: doc._id });
      throw e;
    }
    audit(req, "MARKETING_LIST_IMPORT", `Imported "${name}" (${countryCode}): ${stats.qualified}/${stats.rows} qualified`, doc);
    return ok(res, doc.toObject(), { report, message: `${stats.qualified} of ${stats.rows} addresses qualified` });
  } catch (err) {
    if (err instanceof ListFileError) return fail(res, err.status, err.message, { code: err.code });
    console.error("[marketing-list] import failed:", err);
    return fail(res, 500, "The list could not be imported.");
  }
};

export const listLists = async (req, res) => {
  try {
    const scope = scopeOr403(req, res);
    if (!scope) return;
    const q = { ...featureCountryFilter(scope, req.query.countryCode) };
    if (["ACTIVE", "ARCHIVED"].includes(req.query.status)) q.status = req.query.status;
    const search = String(req.query.search || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (search) q.name = { $regex: search, $options: "i" };
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const [rows, total] = await Promise.all([
      MarketingListModel.find(q).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select("-history").populate("createdBy", "name").lean(),
      MarketingListModel.countDocuments(q),
    ]);
    const used = rows.length
      ? await MarketingEmailModel.aggregate([
          { $match: { "audience.listIds": { $in: rows.map((r) => r._id) }, countryCode: { $in: [...new Set(rows.map((r) => r.countryCode))] } } },
          { $unwind: "$audience.listIds" },
          { $match: { "audience.listIds": { $in: rows.map((r) => r._id) } } },
          { $group: { _id: "$audience.listIds", campaigns: { $sum: 1 }, lastUsedAt: { $max: "$createdAt" } } },
        ])
      : [];
    const usedBy = new Map(used.map((u) => [String(u._id), u]));
    const data = rows.map((r) => ({ ...r, campaignsUsed: usedBy.get(String(r._id))?.campaigns || 0, lastUsedAt: usedBy.get(String(r._id))?.lastUsedAt || null }));
    return ok(res, data, { pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } });
  } catch (err) { return fail(res, 500, err.message); }
};

export const getList = async (req, res) => {
  try {
    const loaded = await loadList(req, res, req.params.id);
    if (!loaded) return;
    const campaigns = await MarketingEmailModel.find({ "audience.listIds": loaded.doc._id, countryCode: loaded.doc.countryCode })
      .select("name status stats createdAt sendStartedAt sendCompletedAt audienceSnapshot.total audienceSnapshot.bySource").sort({ createdAt: -1 }).limit(100).lean();
    return ok(res, loaded.doc.toObject(), { campaigns });
  } catch (err) { return fail(res, 500, err.message); }
};

export const listEntries = async (req, res) => {
  try {
    const loaded = await loadList(req, res, req.params.id);
    if (!loaded) return;
    const q = { listId: loaded.doc._id };
    if (["QUALIFIED", "REJECTED"].includes(req.query.status)) q.status = req.query.status;
    if (REJECT_REASONS.includes(req.query.reason)) q.reason = req.query.reason;
    const search = String(req.query.search || "").trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (search) q.email = { $regex: search };
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const [rows, total] = await Promise.all([
      MarketingListEntryModel.find(q).sort({ row: 1 }).skip((page - 1) * limit).limit(limit).select("row email name status reason").lean(),
      MarketingListEntryModel.countDocuments(q),
    ]);
    return ok(res, rows, { pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } });
  } catch (err) { return fail(res, 500, err.message); }
};

export const exportList = async (req, res) => {
  try {
    const loaded = await loadList(req, res, req.params.id);
    if (!loaded) return;
    const which = ["QUALIFIED", "REJECTED"].includes(req.query.status) ? req.query.status : "ALL";
    const q = { listId: loaded.doc._id, ...(which === "ALL" ? {} : { status: which }) };
    const rows = await MarketingListEntryModel.find(q).sort({ row: 1 }).select("row email name status reason").lean();
    const csv = stringify([["Row", "Email", "Name", "Status", "Reason"], ...rows.map((r) => [r.row, safeCell(r.email), safeCell(r.name), r.status, r.reason])]);
    const base = String(loaded.doc.name).replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 60) || "list";
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${base}-${which.toLowerCase()}.csv"`);
    return res.send("﻿" + csv);
  } catch (err) { return fail(res, 500, err.message); }
};

export const updateList = async (req, res) => {
  try {
    const loaded = await loadList(req, res, req.params.id);
    if (!loaded) return;
    const { doc } = loaded;
    if (req.body?.countryCode !== undefined && String(req.body.countryCode).toUpperCase() !== doc.countryCode) return fail(res, 403, "A list's country cannot be changed.");
    if (req.body?.name !== undefined) { const n = sanitizeText(req.body.name, 120); if (!n) return fail(res, 400, "Name is required"); doc.name = n; }
    if (req.body?.description !== undefined) doc.description = sanitizeText(req.body.description, 300);
    if (req.body?.status !== undefined) {
      if (!["ACTIVE", "ARCHIVED"].includes(req.body.status)) return fail(res, 400, "Unknown status");
      if (req.body.status !== doc.status) { doc.status = req.body.status; hist(doc, req, req.body.status === "ARCHIVED" ? "ARCHIVED" : "RESTORED"); }
    }
    await doc.save();
    audit(req, "MARKETING_LIST_UPDATE", `Updated list "${doc.name}" (${doc.status})`, doc);
    return ok(res, doc.toObject(), { message: "Saved" });
  } catch (err) { return fail(res, 500, err.message); }
};

export const deleteList = async (req, res) => {
  try {
    const loaded = await loadList(req, res, req.params.id);
    if (!loaded) return;
    const { doc } = loaded;
    const used = await MarketingEmailModel.countDocuments({ "audience.listIds": doc._id, countryCode: doc.countryCode });
    if (used) return fail(res, 409, `This list was used by ${used} campaign(s) and is kept for their history. Archive it instead.`, { code: "LIST_IN_USE" });
    await MarketingListEntryModel.deleteMany({ listId: doc._id });
    await MarketingListModel.deleteOne({ _id: doc._id });
    audit(req, "MARKETING_LIST_DELETE", `Deleted list "${doc.name}"`, doc);
    return ok(res, { _id: doc._id });
  } catch (err) { return fail(res, 500, err.message); }
};
