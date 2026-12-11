// DB-free checks: unavailable products are listed, sellable-only surfaces stay strict,
// and the "back in stock" email is built safely.
import assert from "node:assert/strict";
import { buildClientVisibilityFilter, buildSellableVisibilityFilter } from "../controllers/product.controller.js";
import { buildAvailableEmail } from "../services/productRequestNotify.js";

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

await t("storefront filter admits productAvailability=false products", async () => {
  const f = await buildClientVisibilityFilter();
  assert.equal(f.publish, "PUBLISHED");
  assert.equal(f.productAvailability, undefined, "must not exclude unavailable products");
  assert.deepEqual(f.$or[0], { productAvailability: false });
  assert.ok(f.$or.length > 1, "purchasable clauses still present");
});

await t("sellable filter still excludes unavailable products", async () => {
  const f = await buildSellableVisibilityFilter();
  assert.deepEqual(f.productAvailability, { $ne: false });
  assert.equal(f.publish, "PUBLISHED");
});

await t("availability email escapes HTML and links to the product", async () => {
  const { subject, html } = buildAvailableEmail({
    userName: "<b>Ann</b>", productName: "Lavazza <script>x</script>", productUrl: "https://i-coffee.ng/product/x-1", quantity: 3,
  });
  assert.match(subject, /available again/);
  assert.ok(!html.includes("<script>") && !html.includes("<b>Ann"));
  assert.ok(html.includes('href="https://i-coffee.ng/product/x-1"'));
});

console.log(`${passed}/3 passed`);
process.exit(0);
