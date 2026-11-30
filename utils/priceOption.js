// utils/priceOption.js — the storefront sells two delivery speeds only: "regular" (1-3 days, from stock) and the
// 2-week special order, whose stored key is still "3weeks" (price3weeksDelivery). The old 5-week option is retired:
// any "5weeks" (or "2weeks") that still arrives — an old cart row, a stale client — is treated as the 2-week option.
export const normalizePriceOption = (o) => (o === "3weeks" || o === "5weeks" || o === "2weeks" ? "3weeks" : "regular");
