// server/services/marketing/audience.js
// Who receives a marketing e-mail: every customer of ONE country, de-duplicated by e-mail,
// minus anyone who unsubscribed / bounced. Country always comes from the campaign record
// (never from a request), so a scoped admin can't aim a send at another market.
import UserModel from "../../models/user.model.js";
import CustomerModel from "../../models/customer.model.js";
import SubscriberModel from "../../models/subscriber.model.js";
import SuppressionModel from "../../models/marketing-suppression.model.js";
import MarketingListModel from "../../models/marketing-list.model.js";
import MarketingListEntryModel from "../../models/marketing-list-entry.model.js";
import MarketingEmailModel from "../../models/marketing-email.model.js";
import RecipientModel from "../../models/marketing-recipient.model.js";

const EMAIL_RX = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
export const isValidEmail = (e) => typeof e === "string" && e.length <= 254 && EMAIL_RX.test(e);
export const MAX_RECIPIENTS = () => Number(process.env.MARKETING_MAX_RECIPIENTS) || 20000;

/** @returns {Promise<{recipients:Array<{email,name,source}>, suppressed:number, invalid:number, bySource:object}>} */
export async function buildAudience(countryCode, audience = {}, opts = {}) {
  const sources = audience.sources?.length ? audience.sources : ["USERS", "CUSTOMERS", "SUBSCRIBERS"];
  const types = audience.customerTypes || [];
  const verifiedOnly = audience.verifiedOnly !== false;
  const map = new Map();
  const bySource = { USERS: 0, CUSTOMERS: 0, SUBSCRIBERS: 0, LISTS: 0, REMARKETING: 0 };
  let invalid = 0;
  const add = (email, name, source) => {
    const e = String(email || "").trim().toLowerCase();
    if (!isValidEmail(e)) { invalid++; return; }
    if (!map.has(e)) { map.set(e, { email: e, name: String(name || "").trim(), source }); bySource[source]++; }
  };

  if (sources.includes("USERS")) {
    const q = { role: "USER", countryCode, status: "Active" };
    if (verifiedOnly) q.verify_email = true;
    if (types.length) q.subRole = { $in: types };
    for (const u of await UserModel.find(q).select("email name").lean()) add(u.email, u.name, "USERS");
  }
  if (sources.includes("CUSTOMERS")) {
    const q = { countryCode };
    if (types.length) q.customerType = { $in: types };
    for (const c of await CustomerModel.find(q).select("email name").lean()) add(c.email, c.name, "CUSTOMERS");
  }
  if (sources.includes("SUBSCRIBERS") && !types.length) {
    for (const s of await SubscriberModel.find({ countryCode, isActive: true }).select("email").lean()) add(s.email, "", "SUBSCRIBERS");
  }

  // Imported spreadsheet lists — only QUALIFIED rows, only lists of THIS country, never archived ones.
  if (sources.includes("LISTS") && (audience.listIds || []).length) {
    const lists = await MarketingListModel.find({ _id: { $in: audience.listIds }, countryCode, status: "ACTIVE" }).select("_id").lean();
    if (lists.length) {
      const cursor = MarketingListEntryModel.find({ listId: { $in: lists.map((l) => l._id) }, countryCode, status: "QUALIFIED" }).select("email name").lean().cursor();
      for await (const e of cursor) add(e.email, e.name, "LISTS");
    }
  }

  // Re-marketing — people of an EARLIER campaign of this country (never another country's, never itself).
  const rm = audience.remarketing || {};
  if (sources.includes("REMARKETING") && rm.campaignId && String(rm.campaignId) !== String(opts.selfId || "")) {
    const prev = await MarketingEmailModel.findOne({ _id: rm.campaignId, countryCode }).select("_id").lean();
    if (prev) {
      const q = { marketingEmailId: prev._id, countryCode };
      if (rm.segment === "SENT") q.status = "SENT";
      else if (rm.segment === "NOT_DELIVERED") q.status = { $in: ["FAILED", "SKIPPED", "PENDING", "SENDING"] };
      const cursor = RecipientModel.find(q).select("email name").lean().cursor();
      for await (const r of cursor) add(r.email, r.name, "REMARKETING");
    }
  }

  const emails = [...map.keys()];
  let suppressed = 0;
  if (emails.length) {
    const rows = await SuppressionModel.find({ countryCode, email: { $in: emails } }).select("email").lean();
    for (const r of rows) { if (map.delete(r.email)) suppressed++; }
  }
  return { recipients: [...map.values()], suppressed, invalid, bySource };
}
