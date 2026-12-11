# Addendum 12 — Products "not available for sale" stay visible

- Root cause: `buildClientVisibilityFilter` required `productAvailability !== false`, so unchecked products vanished from shop, search, carousels and category pages.
- Now: storefront listings and the detail page show published products with `productAvailability === false`. Card shows a "Not available" badge and a Request Product button; cart/order controllers still reject them.
- `buildSellableVisibilityFilter` keeps the old strict rule for campaign pages and the SEO sitemap.
- When an admin re-checks "Product Available for Sale" (and the product stays PUBLISHED), every customer with an open (PENDING/PROCESSING) request is emailed once; `productRequest.notifiedAt` is stamped and shown in the admin Product Requests detail. Failed sends are retried on the next toggle.
- Needs `FRONTEND_URL` and the existing `EMAIL_USER` / `EMAIL_APP_PASSWORD` env vars.
