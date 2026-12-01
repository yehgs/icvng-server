# PRD Addendum 10 — Persistent reference-data cache and catalogue preview fix
Date: 2026-12-01 · Applies to: server, client (storefront), admin, mobile

## 1. Problem
1. Every visit re-fetched categories, sub-categories, brands, banners, sliders and home blocks; each screen fetched its own copy.
2. Catalogue preview failed with "1435 products match — too many to print with images (max 600)", because preview used the same cap as the PDF.

## 2. Reference store (shared engine)
`referenceStore.js` + `useReference.js` (identical on client, admin, mobile; only the storage adapter differs: `localStorage` on web, `AsyncStorage` on mobile).
- **Load once, share everywhere**: concurrent calls for a key are de-duplicated; one warm-up pass (`loadAllReferenceData`) fetches all lists in parallel.
- **Persistent**: saved under `namespace:v<version>:<scope>:<key>`. Opening the app paints saved data instantly.
- **Stale-while-revalidate**: fresh (< staleMs) → no network; older → show saved copy and refresh quietly, subscribers re-render; older than maxAgeMs → treated as missing.
- **Scope**: storefront = host + saved language (`auto` when none); mobile = country + saved language; admin = host. Switching country/language never shows another market's data.
- **Safety**: failed fetches are never saved and never replace a good copy; offline keeps the saved copy; quota/storage errors fall back to memory; entries > 1.5 MB are not persisted; schema `version` bump invalidates everything; `prune()` removes expired/foreign-version entries at start-up.

| App | stale | max age | Cached |
|---|---|---|---|
| Storefront | 5 min | 24 h | categories, sub-categories, category structure, brands, tags, attributes, roast areas, compatible-system structure, sliders, banners by position, home-content blocks |
| Admin | 60 s | 12 h | categories, sub-categories, category structure, brands, tags, attributes, roast areas (public taxonomy only) |
| Mobile | 10 min | 3 days | categories, sub-categories, category structure, brands, header/testimonial blocks, side banners |

**Not cached (by design)**: products, stock, prices, orders, carts, and in admin anything role/country-scoped or concurrently edited (banners/sliders/home-content lists). ~1,400 products with per-country price and stock would exceed the ~5 MB localStorage budget and go stale in minutes; products stay server-paginated.

## 3. Findings during the audit
Server list endpoints (`category`, `sub-category`, `brand`, …) ignore `slug`/`category` params and always return the full list. The storefront now resolves slug/category client-side from the cached list (previously those calls silently returned everything).

## 4. Admin behaviour
- `cachedList(key, fetcher, {fresh})`; management screens (Brand, Sub-category, Category, Tag, Attribute, Roast area) read with `{fresh:true}` so edit screens show database truth.
- Every create/update/delete/add/remove on those APIs clears the affected keys (`invalidating`). Sign-out clears the store; sign-in warms it (`warmReferenceData`).

## 5. Catalogue preview
- Preview loads only the newest `PREVIEW_PRODUCTS = 24` products and is exempt from the 600 cap; the UI shows "sample of N" with the true total (`X-Catalogue-Total`, `X-Catalogue-Previewed`).
- With price/availability post-filters, up to 5,000 image-free documents are scanned so the count is exact.
- Full PDF/print keep the cap. A 413 `TOO_MANY_PRODUCTS` now carries `details {total, max, withImages}`; the admin offers "retry without images" instead of a dead-end toast.

## 6. Tests
`server/tests/catalogue_preview_int.mjs` (6 checks), `client/tests/referenceStore.test.mjs` (9 checks); existing campaign, HR, marketing, social, SEO, shop-delivery and chat-catalogue suites re-run green. Client and admin production builds pass.

## 7. Limitations
- No cross-tab sync (another tab's change shows after its stale window or reload).
- localStorage ≈ 5 MB per origin; large sliders/banner lists are skipped if > 1.5 MB.
- Mobile changes were parse-checked (esbuild) but **not run on a device/simulator**; run `npx expo start` and test cold start, offline start and country switch before release. `@react-native-async-storage/async-storage` was already a dependency.
- Admin non-en/fr/it locales fall back to English for the two new catalogue strings.
