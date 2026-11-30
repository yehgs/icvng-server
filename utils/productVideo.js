// utils/productVideo.js — the optional product-page video.
// Stored as product.video = { type: "EMBED" | "UPLOAD", url, poster? }.
// EMBED (default): a YouTube or Vimeo link, normalised to its privacy-friendly embed URL. Only those hosts are accepted,
// so an admin can never inject an arbitrary iframe source. UPLOAD: an https video file (our own Cloudinary upload, or any https mp4/webm/mov).
const YT_ID = /^[A-Za-z0-9_-]{11}$/;

function parseUrl(raw) {
  try {
    const u = new URL(String(raw).trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch (_) {
    return null;
  }
}

/** Returns the canonical embed URL for a YouTube/Vimeo link, or null when the link is not one of those. */
export function toEmbedUrl(raw) {
  const u = parseUrl(raw);
  if (!u) return null;
  const host = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be") {
    const id = u.pathname.split("/").filter(Boolean)[0];
    return YT_ID.test(id || "") ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    let id = null;
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else if (["embed", "shorts", "live", "v"].includes(parts[0])) id = parts[1];
    return YT_ID.test(id || "") ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    const id = parts.find((p) => /^\d{5,}$/.test(p));
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }
  return null;
}

const FILE_EXT = /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i;

/**
 * Validate + normalise a submitted video value. Empty/absent → { video: null } (no video; clears it).
 * @returns {{ video: object|null, error?: string }}
 */
export function normalizeProductVideo(input) {
  if (input === undefined) return { video: undefined };
  if (input === null || input === "" || !input.url) return { video: null };
  const type = String(input.type || "EMBED").toUpperCase();
  const url = String(input.url).trim();
  if (type === "EMBED") {
    const embed = toEmbedUrl(url);
    if (!embed) return { video: null, error: "Video link must be a YouTube or Vimeo URL (or switch to uploading a video file)" };
    return { video: { type: "EMBED", url: embed, poster: safePoster(input.poster) } };
  }
  if (type === "UPLOAD") {
    const u = parseUrl(url);
    if (!u || u.protocol !== "https:") return { video: null, error: "Uploaded video must be an https URL" };
    const cloud = /(^|\.)res\.cloudinary\.com$/.test(u.hostname) && u.pathname.includes("/video/");
    if (!cloud && !FILE_EXT.test(u.pathname + u.search)) return { video: null, error: "Video file must be mp4, webm or mov" };
    return { video: { type: "UPLOAD", url: u.toString(), poster: safePoster(input.poster) } };
  }
  return { video: null, error: "Unknown video type" };
}

function safePoster(p) {
  const u = p ? parseUrl(p) : null;
  return u && u.protocol === "https:" ? u.toString() : "";
}
