// server/models/marketing-list.model.js
//
// An imported, QUALIFIED e-mail list (from a spreadsheet) that e-mail campaigns can target.
// One list belongs to exactly ONE country (fixed at import, enforced by utils/featureScope.js).
// The entries live in MarketingListEntry; this record is the summary + import history.
// Which campaigns used the list is NOT duplicated here: it is derived from
// MarketingEmail.audience.listIds, so the history can never drift.
import mongoose from "mongoose";
import { countryField } from "../config/countrySchema.js";

export const LIST_STATUSES = ["ACTIVE", "ARCHIVED"];

const historySchema = new mongoose.Schema(
  { at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, byName: String, action: String, note: String },
  { _id: false },
);

const listSchema = new mongoose.Schema(
  {
    ...countryField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    fileName: { type: String, default: "" },
    fileType: { type: String, default: "" },
    status: { type: String, enum: LIST_STATUSES, default: "ACTIVE", index: true },
    stats: {
      rows: { type: Number, default: 0 },
      qualified: { type: Number, default: 0 },
      rejected: { type: Number, default: 0 },
      byReason: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);
listSchema.index({ countryCode: 1, createdAt: -1 });

export default mongoose.models.MarketingList || mongoose.model("MarketingList", listSchema);
