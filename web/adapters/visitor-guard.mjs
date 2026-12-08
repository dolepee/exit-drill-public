// Allowance protection in front of /api/check.
//
// Three gates, cheapest first, all before any provider read:
//   1. Browser-origin gate — refuses what a foreign page can make a visitor's
//      browser send (fetch metadata first, then Origin and Referer).
//   2. Per-visitor limit — a modest daily bucket keyed by an HMAC of the client
//      address and the UTC day. Only the digest is stored; the address is never
//      written to durable storage.
//   3. Global daily backstop — unchanged, 200/day by default.
//
// The origin gate stops cross-site *browser* requests. It cannot identify a
// server-side script, which is why the per-visitor and global limits remain.

export const DEFAULT_VISITOR_LIMIT = 6;
const SITE_OK = new Set(["same-origin", "none"]);
const DEST_REFUSED = new Set(["image", "script", "iframe", "frame", "embed", "object", "audio", "video"]);

export function msUntilNextUtcDay(now = Date.now()) {
  return Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1) - now;
}

/** Why a request cannot be this site's own page, or null when it is acceptable. */
export function foreignRequestReason(request, siteOrigin) {
  const h = request.headers;
  const site = (h.get("sec-fetch-site") ?? "").toLowerCase();
  const mode = (h.get("sec-fetch-mode") ?? "").toLowerCase();
  const dest = (h.get("sec-fetch-dest") ?? "").toLowerCase();
  const origin = h.get("origin");
  const referer = h.get("referer");
  // Modern browsers always send Sec-Fetch-Site and a page cannot forge it.
  if (site && !SITE_OK.has(site)) return "CROSS_SITE_FETCH_METADATA";
  // A no-cors or element-initiated request is a beacon, not our page's fetch().
  if (mode === "no-cors") return "NO_CORS_BEACON";
  if (dest && DEST_REFUSED.has(dest)) return "ELEMENT_BEACON";
  // Secondary signals, so a stripped Sec-Fetch-Site is not a free pass.
  if (origin && origin !== siteOrigin) return "FOREIGN_ORIGIN";
  if (referer) {
    try {
      if (new URL(referer).origin !== siteOrigin) return "FOREIGN_REFERER";
    } catch {
      return "INVALID_REFERER";
    }
  }
  return null;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Digest of address + day. Null when there is no salt or no address. */
export async function visitorKey({ request, salt, day }) {
  const ip = request.headers.get("cf-connecting-ip");
  if (!salt || !ip) return null;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(day + "\u0000" + ip)));
  return "v:" + hex(digest.subarray(0, 8));
}

export function normaliseVisitorLimit(value, fallback = DEFAULT_VISITOR_LIMIT) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Run the gates in order and stop at the first refusal. `stores.cap.increment(day)`
 * and `stores.visitors.increment(key, day)` are atomic. Nothing here reads a provider,
 * so a refusal cannot cost a paid call.
 */
export async function guardCheckRequest({ request, siteOrigin, salt, day, stores, capLimit = 200, visitorLimit = DEFAULT_VISITOR_LIMIT, now = Date.now() }) {
  const foreign = foreignRequestReason(request, siteOrigin);
  if (foreign) return { allowed: false, status: 403, error: "CROSS_SITE_REQUEST", reason: foreign };

  const safeVisitorLimit = normaliseVisitorLimit(visitorLimit, null);
  if (safeVisitorLimit === null) return { allowed: false, status: 503, error: "VISITOR_LIMIT_MISCONFIGURED" };
  if (!Number.isSafeInteger(capLimit) || capLimit <= 0) return { allowed: false, status: 503, error: "CAP_MISCONFIGURED" };

  const key = await visitorKey({ request, salt, day });
  if (key) {
    let used;
    try {
      used = await stores.visitors.increment(key, day);
    } catch {
      return { allowed: false, status: 503, error: "VISITOR_LIMIT_UNAVAILABLE" };
    }
    if (!Number.isSafeInteger(used) || used < 1) return { allowed: false, status: 503, error: "VISITOR_LIMIT_UNAVAILABLE" };
    if (used > safeVisitorLimit) {
      return { allowed: false, status: 429, error: "VISITOR_LIMIT_REACHED", used, limit: safeVisitorLimit, retryAfterSeconds: Math.ceil(msUntilNextUtcDay(now) / 1000) };
    }
  }

  let used;
  try {
    used = await stores.cap.increment(day);
  } catch {
    return { allowed: false, status: 503, error: "CAP_UNAVAILABLE" };
  }
  if (!Number.isSafeInteger(used) || used < 1) return { allowed: false, status: 503, error: "CAP_UNAVAILABLE" };
  if (used > capLimit) {
    return { allowed: false, status: 429, error: "DAILY_CAP_REACHED", used, limit: capLimit, retryAfterSeconds: Math.ceil(msUntilNextUtcDay(now) / 1000) };
  }
  return { allowed: true, status: 200, visitorLimited: Boolean(key) };
}

/** Bind the gates to the existing per-day Durable Object namespace. */
export function guardStoresFrom(env, { binding = "DAILY_CAP" } = {}) {
  const call = async (path, day, key = "") => {
    const id = env[binding].idFromName(day);
    const stub = env[binding].get(id);
    const res = await stub.fetch(`https://cap.internal${path}?day=${encodeURIComponent(day)}&key=${encodeURIComponent(key)}`, { method: "POST" });
    if (!res.ok) throw new Error(`guard store ${res.status}`);
    return Number((await res.json()).count);
  };
  return {
    cap: { increment: (day) => call("/increment", day) },
    visitors: { increment: (key, day) => call("/visitor", day, key) },
  };
}
