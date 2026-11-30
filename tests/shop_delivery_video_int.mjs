// Run: TEST_MONGO_URI=mongodb://127.0.0.1:27018 node tests/shop_delivery_video_int.mjs
// Round 9: delivery filter + fast-first ordering, 5-week retirement, campaign filter, /live list,
// delete of unpublished campaigns, product video validation.
process.env.SECRET_KEY_ACCESS_TOKEN = "testsecret";
process.env.CAMPAIGN_CACHE_TTL_MS = "0";
delete process.env.OPENAI_API_KEY;
import assert from "assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import request from "supertest";

await mongoose.connect((process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27018") + "/icv_test_r9_" + Date.now());
const { default: countryDetect } = await import("../middleware/countryDetect.js");
const { default: countryContext } = await import("../middleware/countryContext.js");
const { default: campaignRouter } = await import("../route/campaign.route.js");
const { default: productRouter } = await import("../route/product.route.js");
const { default: campaignPricingResponse } = await import("../middleware/campaignPricingResponse.js");
const { default: User } = await import("../models/user.model.js");
const { default: Product } = await import("../models/product.model.js");
const { default: Category } = await import("../models/category.model.js");
const { default: Campaign } = await import("../models/campaign.model.js");
for (const m of ["tag", "attribute", "brand", "subCategory", "compatible", "roasted-area"]) await import(`../models/${m}.model.js`).catch(() => {});
const { refreshCountryCache } = await import("../services/countryService.js");
const { toEmbedUrl, normalizeProductVideo } = await import("../utils/productVideo.js");
const { evaluatePurchasability } = await import("../utils/manualOrderValidation.js");
await refreshCountryCache();

// The local FerretDB used for tests has no $lookup. The shop pipeline only uses $lookup/$unwind to populate
// references AFTER filtering/sorting/paging, so dropping those stages here keeps every filter/sort/page assertion honest.
const realAggregate = Product.aggregate.bind(Product);
Product.aggregate = (pipeline) => realAggregate(pipeline.filter((st) => !("$lookup" in st) && !("$unwind" in st)));

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(countryDetect);
app.use(countryContext);
app.use("/api/campaign", campaignRouter);
app.use("/api/product", campaignPricingResponse, productRouter);
const NG = { "X-Storefront-Host": "i-coffee.ng" };
const mgr = await User.create({ name: "M", email: "m@t.com", password: "x", role: "ADMIN", subRole: "MANAGER", scope: "COUNTRY", assignedCountry: "NG", status: "Active", avatar: "https://img/a.png" });
const H = { Authorization: `Bearer ${jwt.sign({ id: String(mgr._id) }, "testsecret")}` };
const day = 86400000;
let passed = 0; const ok = (n) => { passed++; console.log("  ✓", n); };

const cat = await Category.create({ name: "Coffee", slug: "coffee" });
const machineCat = await Category.create({ name: "Capsule Machine", slug: "capsule-machine" });
let k = 0;
const mk = (o = {}) => Product.create({ name: "P" + ++k, image: ["https://i/x.png"], category: [cat._id], shortDescription: "s", productType: "COFFEE_BEANS", btcPrice: 5000, price: 5000, productAvailability: true, publish: "PUBLISHED", warehouseStock: { enabled: true, onlineStock: 10 }, slug: "p" + k, sku: "S" + k, ...o });
// created order: slow1 (oldest) → fast1 → slow2 → fast2 (newest). Fast-first must beat "newest first".
const slow1 = await mk({ name: "Slow1", warehouseStock: { enabled: true, onlineStock: 0 }, price3weeksDelivery: 4000 });
await new Promise((r) => setTimeout(r, 15));
const fast1 = await mk({ name: "Fast1" });
await new Promise((r) => setTimeout(r, 15));
const slow2 = await mk({ name: "Slow2", warehouseStock: { enabled: true, onlineStock: 0 }, price3weeksDelivery: 4000 });
await new Promise((r) => setTimeout(r, 15));
const fast2 = await mk({ name: "Fast2" });
// A machine: no stock, only the 2-week price (5-week retired) → must be purchasable & in the 2-week list.
const machine = await mk({ name: "Machine", productType: "MACHINE", category: [machineCat._id], warehouseStock: { enabled: true, onlineStock: 0 }, price3weeksDelivery: 90000, price5weeksDelivery: 120000 });
// Old-style machine with ONLY a 5-week price is no longer purchasable.
const oldMachine = await mk({ name: "OldMachine", productType: "MACHINE", category: [machineCat._id], warehouseStock: { enabled: true, onlineStock: 0 }, price3weeksDelivery: 0, price5weeksDelivery: 120000 });

const search = (b) => request(app).post("/api/product/search-product").set(NG).send(b);
const names = (r) => r.body.data.map((p) => p.name);

console.log("5-week retired");
assert.equal(evaluatePurchasability({ productType: "MACHINE", price3weeksDelivery: 90000, warehouseStock: { enabled: true, onlineStock: 0 } }, ["capsule-machine"]).purchasable, true);
assert.equal(evaluatePurchasability({ productType: "MACHINE", price5weeksDelivery: 120000, warehouseStock: { enabled: true, onlineStock: 0 } }, ["capsule-machine"]).purchasable, false);
ok("a machine is purchasable on its 2-week price; a 5-week-only machine is not");
let r = await search({ limit: 50 });
assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
assert.ok(names(r).includes("Machine") && !names(r).includes("OldMachine"));
ok("shop lists the machine (2-week) and hides the 5-week-only one");

console.log("delivery filter + default ordering");
assert.deepEqual(names(r).slice(0, 2).sort(), ["Fast1", "Fast2"]);
assert.deepEqual(names(r), ["Fast2", "Fast1", "Machine", "Slow2", "Slow1"], "fast (newest first) then 2-week (newest first)");
ok("no sort: 1-3 day products come first, then 2-week products");
const p1 = await search({ limit: 3, page: 1 }); const p2 = await search({ limit: 3, page: 2 });
assert.deepEqual([...names(p1), ...names(p2)], names(r));
assert.equal(p1.body.totalCount, 5); assert.equal(p2.body.data.length, 2);
ok("pagination crosses the fast/2-week boundary without gaps or repeats");
r = await search({ delivery: "fast", limit: 50 });
assert.deepEqual(names(r).sort(), ["Fast1", "Fast2"]); assert.equal(r.body.totalCount, 2);
r = await search({ delivery: "twoweeks", limit: 50 });
assert.deepEqual(names(r).sort(), ["Machine", "Slow1", "Slow2"]); assert.equal(r.body.totalCount, 3);
ok("delivery=fast → in-stock only; delivery=twoweeks → special-order only");
r = await search({ sort: "name_asc", limit: 50 });
assert.deepEqual(names(r), ["Fast1", "Fast2", "Machine", "Slow1", "Slow2"]);
ok("an explicit sort overrides the fast-first default");
r = await search({ category: String(cat._id), limit: 50 });
assert.deepEqual(names(r), ["Fast2", "Fast1", "Slow2", "Slow1"]);
ok("fast-first holds inside a category");

console.log("campaign filter + live list");
let res = await request(app).post("/api/campaign/admin/create").set(H).set(NG).send({ name: "Black Friday", type: "BLACK_FRIDAY", startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 5 * day).toISOString(), theme: { backgroundColor: "#0A0A0A" } });
assert.equal(res.status, 200, JSON.stringify(res.body));
const camp = res.body.data;
res = await request(app).post(`/api/campaign/admin/${camp._id}/rules`).set(H).set(NG).send({ name: "20%", discountType: "PERCENTAGE", discountValue: 20, scope: "PRODUCT", productIds: [String(fast1._id), String(slow1._id)] });
assert.equal(res.status, 200, JSON.stringify(res.body));
res = await request(app).get("/api/campaign/live").set(NG);
assert.equal(res.status, 200); assert.equal(res.body.data.campaigns.length, 0, "draft campaigns are not live");
res = await request(app).post(`/api/campaign/admin/${camp._id}/publish`).set(H).set(NG).send({});
assert.equal(res.status, 200, JSON.stringify(res.body));
res = await request(app).get("/api/campaign/live").set(NG);
assert.equal(res.body.data.campaigns.length, 1);
const live = res.body.data.campaigns[0];
assert.equal(live.slug, camp.slug); assert.equal(live.maxPercentage, 20); assert.ok(live.theme.backgroundColor);
ok("GET /campaign/live lists only live campaigns with slug, % and theme colours");
r = await search({ campaign: live.slug, limit: 50 });
assert.deepEqual(names(r), ["Fast1", "Slow1"], "campaign filter returns its products, fast first");
assert.equal(r.body.totalCount, 2);
r = await search({ campaign: live.slug, delivery: "twoweeks", limit: 50 });
assert.deepEqual(names(r), ["Slow1"]);
ok("campaign filter works alone and combined with the delivery filter");
r = await search({ campaign: "no-such-campaign", limit: 50 });
assert.equal(r.body.totalCount, 0);
ok("unknown / ended campaign slug → no products");

console.log("delete unpublished campaigns");
const del = (id) => request(app).delete(`/api/campaign/admin/${id}`).set(H).set(NG);
assert.equal((await del(camp._id)).status, 409, "published campaign cannot be deleted");
const mkC = async (extra = {}) => (await request(app).post("/api/campaign/admin/create").set(H).set(NG).send({ name: "Tmp " + Math.random().toString(36).slice(2, 6), type: "CUSTOM", startsAt: new Date(Date.now() + day).toISOString(), endsAt: new Date(Date.now() + 3 * day).toISOString(), ...extra })).body.data;
const draft = await mkC();
assert.equal((await del(draft._id)).status, 200); assert.equal(await Campaign.findById(draft._id), null);
ok("a draft can be deleted");
const sched = await mkC();
await Campaign.updateOne({ _id: sched._id }, { publishState: "DRAFT", publishedAt: null });
assert.equal((await del(sched._id)).status, 200);
ok("a created-but-never-published campaign can be deleted");
const paused = await mkC(); await Campaign.updateOne({ _id: paused._id }, { publishedAt: new Date(), publishState: "PUBLISHED" });
assert.equal((await del(paused._id)).status, 409);
ok("a campaign that was published stays (archive it instead)");

console.log("product video");
assert.equal(toEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
assert.equal(toEmbedUrl("https://youtu.be/dQw4w9WgXcQ?t=3"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
assert.equal(toEmbedUrl("https://youtube.com/shorts/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
assert.equal(toEmbedUrl("https://vimeo.com/123456789"), "https://player.vimeo.com/video/123456789");
assert.equal(toEmbedUrl("https://evil.example.com/embed/x"), null);
assert.equal(toEmbedUrl("javascript:alert(1)"), null);
ok("YouTube / Vimeo links become embed URLs; other hosts and javascript: are rejected");
assert.equal(normalizeProductVideo({ type: "EMBED", url: "https://evil.com/v" }).error !== undefined, true);
assert.equal(normalizeProductVideo({ type: "UPLOAD", url: "http://x.com/a.mp4" }).error !== undefined, true);
assert.equal(normalizeProductVideo({ type: "UPLOAD", url: "https://cdn.x.com/a.mp4" }).video.type, "UPLOAD");
assert.equal(normalizeProductVideo({ type: "UPLOAD", url: "https://res.cloudinary.com/d/video/upload/v1/a" }).video.type, "UPLOAD");
assert.equal(normalizeProductVideo("").video, null);
ok("upload videos must be https mp4/webm/mov or Cloudinary video; empty clears");
const vid = await mk({ name: "WithVideo" });
vid.video = normalizeProductVideo({ type: "EMBED", url: "https://youtu.be/dQw4w9WgXcQ" }).video; await vid.save();
r = await search({ search: "WithVideo", limit: 5 });
assert.equal(r.body.data[0].video.url, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
ok("video is returned by the storefront search");

console.log(`\n${passed} checks passed`);
await mongoose.disconnect(); process.exit(0);
