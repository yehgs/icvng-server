// utils/alphaSort.js — alphabetical ordering of storefront menu data (translated names, natural numbers, accents ignored).
const cache = new Map();
const collator = (lang = "en") => {
  const k = String(lang || "en").toLowerCase().split("-")[0];
  if (!cache.has(k)) {
    try { cache.set(k, new Intl.Collator(k, { sensitivity: "base", numeric: true, ignorePunctuation: true })); }
    catch { cache.set(k, new Intl.Collator("en", { sensitivity: "base", numeric: true, ignorePunctuation: true })); }
  }
  return cache.get(k);
};
export const sortAlpha = (list, lang = "en", key = "name") => {
  const c = collator(lang);
  return Array.isArray(list) ? [...list].sort((a, b) => c.compare(String(a?.[key] || ""), String(b?.[key] || ""))) : [];
};
export default sortAlpha;
