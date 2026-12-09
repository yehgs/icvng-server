# Addendum 11 — Sales catalogue access, alphabetical menus, email lists & re-marketing, Christmas logo

## 1. Product catalogue for Sales / Sales Manager
- Server `middleware/catalogueAccess.js`: SALES, SALES_MANAGER and MANAGER may use the catalogue **when country-scoped, for their own country only**
  (country / language / currency stay locked by `catalogueService`). IT, DIRECTOR unchanged. Other country-scoped roles are still refused.
  Previously every country-scoped non-Manager got a 403, which the admin showed as "You do not have access to the product catalogue".
- The salesperson named on a brochure is **auto-selected**. `SALES` is locked to themself (server ignores `contactUserId`, `contact.none` and identity overrides; only a WhatsApp number may be added).
  `SALES_MANAGER`, `MANAGER`, `IT`, `DIRECTOR` can pick any sales contact of the print country (`options.brochure.canSelectContact`).
- `loadSalesContacts` now also lists sales staff *assigned to* the HQ country (scope COUNTRY + NG).

## 2. Alphabetical menus
- Storefront `utils/alphaSort.js` (locale-aware, accent/case-insensitive, natural numbers) applied to categories, sub-categories, brands, tags,
  attributes, roast areas, the header mega-menu (category → sub-category → brand), the compatible-system menu and the shop filters.
- Server `getCategoryStructureController` also sorts by the *translated* name at every level.
- Roast level (Light/Medium/Dark) is intentionally left in intensity order.

## 3. Email lists, qualification, history, re-marketing
- New: `MarketingList`, `MarketingListEntry`; `MarketingEmail.occasion`, `audience.listIds`, `audience.remarketing`, `audienceSnapshot`.
- `POST /api/marketing/admin/lists/import` (xlsx / csv / tsv / txt, 5 MB, 50 000 rows). Each address is qualified or rejected with a reason:
  INVALID_FORMAT, DUPLICATE, TYPO_DOMAIN, DISPOSABLE, ROLE_ADDRESS, NO_MAIL_SERVER (DNS, transient errors never reject), SUPPRESSED (unsubscribed/bounced in that country).
  Env: `MARKETING_MX_CHECK=false` to skip DNS, `MARKETING_BLOCKED_DOMAINS=a.com,b.com` to extend the block list, `MARKETING_LIST_MAX_ROWS`.
- Lists are country-scoped like campaigns (IT/Director pick a country; everyone else is confined to theirs). A list used by a campaign can be archived, not deleted.
- Campaign audience sources `LISTS` and `REMARKETING` (earlier campaign: everyone / only those who received it / only those not reached).
  Suppression is re-applied at send time, and the audience composition is frozen in `audienceSnapshot` for history.
- `POST /api/marketing/admin/:id/remarket` creates a re-marketing draft. Admin: new **Email lists** tab, list detail with history, rejected-row export, campaign history card.
- New dependency: `exceljs` (server) — run `npm install`.

## 4. Christmas logo (Santa hat)
- `client/src/assets/web-logo-christmas.png` — storefront header logo while a CHRISTMAS seasonal campaign is live for the country.
- `client/public/brand/i-coffee-xmas-logo.png` — used in Christmas e-mails (`MarketingEmail.occasion = CHRISTMAS`, served from `https://<storefront domain>/brand/...`;
  deploy the client before sending). New e-mails default to Christmas while a Christmas campaign is live in that country.

## Tests
- `server/tests/marketing_list_unit.mjs` (no DB), `client/tests/alphaSort.test.mjs`, `server/tests/chat_catalogue_int.mjs` updated (needs MongoDB).
