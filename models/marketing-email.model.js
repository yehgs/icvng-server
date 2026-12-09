// server/models/marketing-email.model.js
//
// One bulk e-mail campaign to a country's customers. (Named "MarketingEmail" so
// it can never be confused with the seasonal `Campaign` model.)
// Country is fixed at creation and enforced by utils/featureScope.js.
import mongoose from "mongoose";
import { countryField } from "../config/countrySchema.js";

export const MARKETING_STATUSES = ["DRAFT", "SENDING", "SENT", "FAILED", "CANCELLED"];
export const AUDIENCE_SOURCES = ["USERS", "CUSTOMERS", "SUBSCRIBERS", "LISTS", "REMARKETING"];
export const DEFAULT_AUDIENCE_SOURCES = ["USERS", "CUSTOMERS", "SUBSCRIBERS"]; // what a new campaign starts with
export const REMARKETING_SEGMENTS = ["ALL", "SENT", "NOT_DELIVERED"]; // NOT_DELIVERED = FAILED + SKIPPED + never reached
export const OCCASIONS = ["NONE", "CHRISTMAS"]; // CHRISTMAS → Santa-hat logo in the e-mail header

const historySchema = new mongoose.Schema(
  { at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, byName: String, action: String, note: String },
  { _id: false },
);

const marketingEmailSchema = new mongoose.Schema(
  {
    ...countryField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    subject: { type: String, required: true, trim: true, maxlength: 150 },
    preheader: { type: String, trim: true, maxlength: 150, default: "" },
    language: { type: String, enum: ["en", "fr", "it"], default: "en" }, // footer / button wording
    template: {
      headline: { type: String, trim: true, maxlength: 150, default: "" },
      body: { type: String, maxlength: 8000, default: "" }, // markdown-lite, rendered + escaped server-side
      ctaLabel: { type: String, trim: true, maxlength: 60, default: "" },
      ctaUrl: { type: String, trim: true, maxlength: 500, default: "" },
      heroImage: { type: String, trim: true, maxlength: 500, default: "" },
      accentColor: { type: String, default: "#8B4513" },
      footerNote: { type: String, trim: true, maxlength: 300, default: "" },
      productIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "product" }],
    },
    occasion: { type: String, enum: OCCASIONS, default: "NONE" },
    audience: {
      sources: { type: [String], enum: AUDIENCE_SOURCES, default: DEFAULT_AUDIENCE_SOURCES },
      // Imported spreadsheet lists (source LISTS). Same country as the campaign — checked on save AND at send.
      listIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "MarketingList" }],
      // Re-marketing (source REMARKETING): people from an EARLIER campaign of this country.
      remarketing: {
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "MarketingEmail", default: null },
        segment: { type: String, enum: REMARKETING_SEGMENTS, default: "ALL" },
      },
      customerTypes: { type: [String], enum: ["BTC", "BTB"], default: [] }, // [] = all
      verifiedOnly: { type: Boolean, default: true },
    },
    status: { type: String, enum: MARKETING_STATUSES, default: "DRAFT", index: true },
    stats: {
      total: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      pending: { type: Number, default: 0 },
    },
    // Frozen when the send starts, so history shows exactly WHO the audience was made of (lists, re-marketing, filters)
    // even after lists are archived or the earlier campaign is cleaned up.
    audienceSnapshot: { type: mongoose.Schema.Types.Mixed, default: undefined },
    sendStartedAt: { type: Date, default: null },
    sendCompletedAt: { type: Date, default: null },
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);
marketingEmailSchema.index({ countryCode: 1, createdAt: -1 });

export default mongoose.models.MarketingEmail || mongoose.model("MarketingEmail", marketingEmailSchema);
