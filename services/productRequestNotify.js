// services/productRequestNotify.js
//
// When a product flips from "not available for sale" back to available, email
// every customer who requested it (PENDING / PROCESSING, not yet notified) so
// they can come back and buy. Idempotent: notifiedAt is stamped per request.

import ProductRequestModel from "../models/productRequest.model.js";
import sendEmail from "../config/sendEmail.js";

const OPEN_STATUSES = ["PENDING", "PROCESSING"];

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const slugify = (name = "") =>
  String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function buildAvailableEmail({ userName, productName, productUrl, quantity }) {
  const name = esc(productName);
  return {
    subject: `${productName} is available again`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#222">
  <h2 style="color:#6b3f1d">Good news${userName ? `, ${esc(userName)}` : ""}!</h2>
  <p>You asked us to let you know when <strong>${name}</strong> is available again${quantity ? ` (you requested ${esc(quantity)})` : ""}. It is now back and ready to order.</p>
  <p style="margin:24px 0"><a href="${esc(productUrl)}" style="background:#15803d;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none">View ${name}</a></p>
  <p style="color:#666;font-size:13px">Stock can move quickly, so we recommend ordering soon.</p>
</div>`,
  };
}

export async function notifyRequestersProductAvailable(product) {
  if (!product?._id) return { notified: 0 };
  const base = String(process.env.FRONTEND_URL || "").replace(/\/+$/, "");
  const productUrl = `${base}/product/${slugify(product.name)}-${product._id}`;

  const requests = await ProductRequestModel.find({
    product: product._id,
    status: { $in: OPEN_STATUSES },
    notifiedAt: null,
  }).populate("user", "name email");

  // One email per customer even if they filed several requests.
  const byUser = new Map();
  for (const r of requests) {
    const email = r.user?.email;
    if (!email) continue;
    const entry = byUser.get(String(r.user._id)) || { user: r.user, requests: [] };
    entry.requests.push(r);
    byUser.set(String(r.user._id), entry);
  }

  let notified = 0;
  for (const { user, requests: reqs } of byUser.values()) {
    try {
      const { subject, html } = buildAvailableEmail({
        userName: user.name,
        productName: product.name,
        productUrl,
        quantity: reqs[0].quantity,
      });
      await sendEmail({ sendTo: user.email, subject, html });
      await ProductRequestModel.updateMany(
        { _id: { $in: reqs.map((r) => r._id) } },
        { $set: { notifiedAt: new Date() } },
      );
      notified += 1;
    } catch (err) {
      // Leave notifiedAt null so a later availability toggle retries them.
      console.error(`[productRequest] email to ${user.email} failed:`, err.message);
    }
  }
  return { notified, total: byUser.size };
}
