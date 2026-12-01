// Round 10: previews never load the whole catalogue; only the final PDF/print is capped.
// Run: TEST_MONGO_URI=mongodb://127.0.0.1:27018 node tests/catalogue_preview_int.mjs
process.env.SECRET_KEY_ACCESS_TOKEN = "testsecret";
process.env.OPENAI_API_KEY = "sk-test-0000000000";
import assert from "assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import request from "supertest";

await mongoose.connect((process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27018") + "/icv_test_" + Date.now());
const { default: countryDetect } = await import("../middleware/countryDetect.js");
const { default: countryContext } = await import("../middleware/countryContext.js");
const { default: catalogueRouter } = await import("../route/catalogue.route.js");
const { default: User } = await import("../models/user.model.js");
const { default: Product } = await import("../models/product.model.js");
const { default: Category } = await import("../models/category.model.js");
const { refreshCountryCache } = await import("../services/countryService.js");
const { MAX_PRODUCTS_WITH_IMAGES, PREVIEW_PRODUCTS } = await import("../services/catalogue/catalogueService.js");
await refreshCountryCache();

const app = express();
app.use(express.json()); app.use(cookieParser()); app.use(countryDetect); app.use(countryContext);
app.use("/api/admin/catalogue", catalogueRouter);

const it = await User.create({ name: "IT", email: "it@t.com", password: "x", role: "ADMIN", subRole: "IT", scope: "GLOBAL" });
const h = { Authorization: `Bearer ${jwt.sign({ id: String(it._id) }, "testsecret")}` };
const cat = await Category.create({ name: "Beans", slug: "beans" });
const N = MAX_PRODUCTS_WITH_IMAGES + 50;
await Product.insertMany(Array.from({ length: N }, (_, i) => ({
  name: `P${i}`, slug: `p${i}`, sku: `K${i}`, category: cat._id, productType: "COFFEE_BEANS",
  price: 1000 + i, btcPrice: 1000 + i, publish: "PUBLISHED", image: ["https://res.cloudinary.com/x/image/upload/a.jpg"],
  warehouseStock: { enabled: true, onlineStock: 5 }, stock: 5,
})));
const bin = (res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); };
let ok = 0; const pass = (m) => { ok++; console.log("  ✓", m); };

// 1. the on-screen sample preview no longer errors, and reports the real total
let r = await request(app).post("/api/admin/catalogue/preview").set(h).send({ country: "NG", language: "en", fields: { image: true } });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.data.total, N);
assert.ok(r.body.data.sample.length <= 8);
pass(`preview of ${N} products with images succeeds, total is exact`);

// 2. price filter keeps the count accurate (post-filters)
r = await request(app).post("/api/admin/catalogue/preview").set(h).send({ country: "NG", filters: { priceMin: 1000 + N - 10 } });
assert.equal(r.status, 200);
assert.equal(r.body.data.total, 10);
pass("preview with a price filter still counts exactly");

// 3. the final PDF with images is still capped, but the error is structured so the UI can offer a way out
r = await request(app).post("/api/admin/catalogue/pdf").set(h).send({ country: "NG", fields: { image: true } });
assert.equal(r.status, 413);
assert.equal(r.body.code, "TOO_MANY_PRODUCTS");
assert.deepEqual([r.body.details.total, r.body.details.max, r.body.details.withImages], [N, MAX_PRODUCTS_WITH_IMAGES, true]);
pass("full PDF with images → 413 with { total, max, withImages }");

// 4. …and succeeds without images
r = await request(app).post("/api/admin/catalogue/pdf").set(h).send({ country: "NG", fields: { image: false } }).buffer().parse(bin);
assert.equal(r.status, 200);
assert.equal(r.body.slice(0, 4).toString(), "%PDF");
assert.equal(Number(r.headers["x-catalogue-count"]), N);
pass("full PDF without images contains all products");

// 5. inline brochure preview = a sample, with the true total in headers
r = await request(app).post("/api/admin/catalogue/brochure?inline=1").set(h).send({ country: "NG", fields: { image: true }, contact: { none: true } }).buffer().parse(bin);
assert.equal(r.status, 200, r.body?.toString?.().slice(0, 200));
assert.equal(Number(r.headers["x-catalogue-count"]), PREVIEW_PRODUCTS);
assert.equal(Number(r.headers["x-catalogue-total"]), N);
assert.equal(r.headers["x-catalogue-previewed"], "1");
pass(`brochure preview renders ${PREVIEW_PRODUCTS} of ${N} and reports the total`);

// 6. downloading the brochure (not inline) with images is still guarded
r = await request(app).post("/api/admin/catalogue/brochure").set(h).send({ country: "NG", fields: { image: true }, contact: { none: true } });
assert.equal(r.status, 413);
pass("brochure download with images stays guarded");

console.log(`\n${ok} checks passed`);
await mongoose.connection.dropDatabase();
process.exit(0);
