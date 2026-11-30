# PRD Addendum 9 — Delivery filter, 5-week retirement, product video, campaign shop view, home theme, campaign delete

**Date:** 2026-11-23
**Applies to:** `icvng-server`, `icvng-admin`, `icvng-client`, `icvng-mobile`
**Merge into:** `PRD.md` §7 (pricing), §9 (modules) and §12 (change log). Supersedes any earlier mention of a 5-week delivery option.

---

## 1. Shop: delivery filter and default order

- **Two delivery modes** (unchanged meaning): *fast* = in stock, 1 to 3 days (`btcPrice > 0` with online stock, or partner stock); *two-week* = everything else that has `price3weeksDelivery > 0` (shown to shoppers as "2 weeks").
- `POST /api/product/search-product` accepts two new body fields (added **after** the shared `buildProductSearchParams`, which strips unknown keys):
  - `delivery`: `"fast"` | `"twoweeks"` | omitted (all).
  - `campaign`: a campaign slug (see §5).
- **Default order** (no explicit sort, no delivery filter): two-segment pagination, fast products first, then two-week products, newest first inside each segment. This also puts 1 to 3 day products first inside every category. An explicit sort (`price_asc`, `price_desc`, `name_asc`, `name_desc`) or a delivery filter overrides it. `sort=newest` is **not** explicit.
- UI: client `ShopQuickFilters` (chips above the grid, URL kept in sync with `history.replaceState`) and the mobile `ShopQuickFilters` row. Labels live under `shop.*` in every locale (en/fr/it on client and admin; en/fr/it on mobile, other mobile locales fall back to English).

## 2. 5-week delivery retired everywhere

- **Only one special-order option remains: 2 weeks** (`price3weeksDelivery`, key `"3weeks"`). Machines included: they no longer have a 5-week price.
- **Purchasable rule:** `price3weeksDelivery > 0` OR (`btcPrice > 0` AND online stock). `isProductPurchasable` and `buildPurchasableOr` (2 clauses) use it.
- **Data is not migrated or deleted.** `price5weeksDelivery`, the `"5weeks"` enum values and old cart/order rows stay in the database. Legacy `"5weeks"` is **read as the 2-week option** (`utils/priceOption.js#normalizePriceOption`; campaign `discountSpecFor` and `getBasePrice`; order delivery window 14 days).
- **Migration note:** machines that were sold only on a 5-week price are not purchasable until staff give them a 2-week price. Run a pricing review for `productType = MACHINE` before go-live.
- Shared core (`@yehgs/icvng-core/pricing`) still special-cases machines. Client and mobile wrap it (`utils/getApplicablePrice.js`, `mobile/src/utils/applicablePrice.js`), presenting the product as a non-machine. **Follow-up:** publish a core release without the 5-week branch and drop both wrappers.
- The server pricing controller / margin config still computes `price5weeksDelivery` internally so the config shape does not break; admin hides it (inputs, columns, filters, exports, help text). The bulk price-update template no longer requires a 5-week column and accepts the 2-week header under its old name ("3 Weeks Delivery (With Tax)") too.
- Campaign rules: the 5-week price option is ignored on input (`utils/campaignValidation.js`); the rule UI no longer offers it.

## 3. Product video

- `Product.video = { type: "EMBED" | "UPLOAD", url, poster }` (optional; absent = no video).
- **EMBED** (default): YouTube or Vimeo only. Watch/short/`youtu.be`/Vimeo page links are normalised to `youtube-nocookie.com/embed/...` or `player.vimeo.com/video/...`. Any other host is rejected with a validation error (`utils/productVideo.js`).
- **UPLOAD:** `POST /api/file/upload-video` (multer, 50 MB, mp4/webm/mov, stored on Cloudinary as video). Stored value must be https and a Cloudinary `/video/` URL or a `.mp4/.webm/.mov/.m4v/.ogv` file.
- An empty value clears the video. Create and update both validate.
- Admin: `ProductVideoField` in `ProductForm` (embed/upload radio, upload progress).
- Client: `ProductVideo` button above the thumbnails on the product page, opens a modal (ESC closes, focus returned, body scroll locked). Rendered only when the product has a valid video.
- Mobile: `ProductVideoButton` modal; embeds in a WebView, uploads in `expo-video`. Both are lazy-loaded; if a package is missing from the build the video opens in the in-app browser instead. **New mobile dependencies:** `react-native-webview`, `expo-video` (run `npx expo install react-native-webview expo-video` to pin versions for your SDK, then rebuild the dev client).

## 4. Campaign link = filtered shop view; themed shop and home

- **Link:** `/shop?campaign=<slug>`. `/campaign/:slug` (web) and the `Campaign` screen (mobile) now only redirect to it. The admin campaign editor shows the copyable link and a hint.
- **Shop page theme:** `campaignPageTheme(theme)` (client `utils/campaignTheme.js`, mobile `utils/campaignPageTheme.js`) returns `{bg, surface, text, muted, accent, isDark}`. Background is the campaign's own `backgroundColor`, else black `#101010`. Text and accent are forced to readable contrast (4.5:1 / 3:1) whatever the admin chose.
- A campaign slug that is not live in the shopper's country shows a short "no longer available" notice and the normal shop.
- **Home:** while any campaign is live, the homepage takes the campaign's dark (or custom) background as its major colour: web via `data-home-campaign` and `--hc-*` CSS variables in `index.css`; mobile via the Home screen background.

## 5. Seasonal-campaign filter and home carousel

- `GET /api/campaign/live` (public, country-scoped by the usual country resolution): every campaign live now, light payload (name, slug, tagline, dates, `maxPercentage`, theme colours). Failure returns an empty list on the clients, which then hide the filter and carousel.
- `searchProduct` with `campaign=<slug>` filters to products matched by the campaign's discount rules, using the shared `campaignProductFilter(rules)` (also used by `getPublicCampaignProducts`). An unknown, paused, ended or other-country slug returns **no products** from the server (nothing leaks); the clients notice the slug is not in `/live` and fall back to the normal shop with a short notice.
- Shop filter: "Seasonal offers" chips (All products + one per live campaign), built dynamically from `/live`.
- Home carousel: `HomeCampaignCarousel` (client and mobile), up to 2 live campaigns, 16 products each, "See all deals" links to the filtered shop. Renders nothing when no campaign or no products.

## 6. Delete created or draft campaigns

- `DELETE /api/campaign/:id` (`manage` permission, country-scoped like every campaign write).
- **Blocked only if** the campaign has been published (`publishedAt` set or `publishState === "PUBLISHED"`) **or** is referenced by orders. Drafts and never-published campaigns can always be deleted; published ones must be archived instead (audit trail preserved).
- Admin: Delete button in the campaign editor (`data-testid="campaign-delete"`) and a trash column in the list, both behind a confirm dialog. Strings under `campaigns.action/confirm` in en/fr/it.

## 7. Tests and verification

- New: `tests/shop_delivery_video_int.mjs` (16 checks: delivery filter, default ordering across pages, campaign filter, video validation/normalisation, delete rule).
- Updated for retired 5-week behaviour: `campaign_pricing_unit`, `campaign_rule_validation_unit`.
- Unchanged and still green: `campaign_api_int`, `campaign_roles_int`, `campaign_checkout_int`.
- **Test-environment limitation:** local runs use FerretDB, which has no `$lookup`; the new integration test stubs `Product.aggregate` to drop `$lookup`/`$unwind`. Production MongoDB is unaffected, but the lookup stage itself was **not** exercised by the local run. Run the suite once against a real MongoDB / Atlas before release.
- Not exercised in the build sandbox: mobile on a device or simulator (only syntax-parsed), Cloudinary video upload, live YouTube/Vimeo playback.

## 8. Change-log entry (for PRD §12)

> 2026-11-23 — Shop delivery filter (fast first by default), 5-week delivery retired (legacy rows read as 2-week), product video (embed/upload, modal), campaign link = `/shop?campaign=<slug>` with campaign/black shop background, themed homepage, live-campaign filter and home carousel, deletable draft campaigns. See Addendum 9.
