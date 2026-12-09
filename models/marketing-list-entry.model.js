// server/models/marketing-list-entry.model.js — one row of an imported e-mail list, with its qualification verdict.
import mongoose from "mongoose";

const entrySchema = new mongoose.Schema(
  {
    listId: { type: mongoose.Schema.Types.ObjectId, ref: "MarketingList", required: true },
    countryCode: { type: String, required: true },
    row: { type: Number, default: 0 },
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, default: "" },
    status: { type: String, enum: ["QUALIFIED", "REJECTED"], required: true },
    reason: { type: String, default: "" },
  },
  { timestamps: false },
);
// A rejected DUPLICATE row shares its e-mail with the qualified one, so uniqueness is per (list,row).
entrySchema.index({ listId: 1, row: 1 }, { unique: true });
entrySchema.index({ listId: 1, status: 1, email: 1 });

export default mongoose.models.MarketingListEntry || mongoose.model("MarketingListEntry", entrySchema);
