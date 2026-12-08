// Sitewide daily request cap for /api/check.
//
// One Durable Object instance per UTC day, and storage is the only authority:
// every request runs a read-modify-write inside storage.transaction(), so a
// restart mid-day continues from the persisted count instead of reopening the
// allowance. Only /api/check is metered, which is what keeps both replays usable
// when the budget is spent.

export const DEFAULT_DAILY_LIMIT = 200;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function utcDayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function msUntilNextUtcDay(now = Date.now()) {
  const next = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate() + 1,
  );
  return next - now;
}

/** A limit must be a positive safe integer; anything else is a configuration fault. */
export function normaliseLimit(limit, fallback = DEFAULT_DAILY_LIMIT) {
  if (limit === undefined || limit === null || limit === "") return fallback;
  const value = typeof limit === "number" ? limit : Number(limit);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

/**
 * Enforce the cap through an injected store so the rule is testable without
 * Cloudflare. `store.increment(dayKey)` must be atomic and return that caller's
 * own count for the day.
 */
export async function enforceDailyCap({ store, limit = DEFAULT_DAILY_LIMIT, now = Date.now() } = {}) {
  const day = utcDayKey(now);
  const safeLimit = normaliseLimit(limit, null);
  if (safeLimit === null) {
    return { allowed: false, status: 503, reason: "CAP_MISCONFIGURED", day, used: null, limit: limit ?? null };
  }
  let used;
  try {
    used = await store.increment(day);
  } catch {
    return { allowed: false, status: 503, reason: "CAP_UNAVAILABLE", day, used: null, limit: safeLimit };
  }
  if (!Number.isSafeInteger(used) || used < 1) {
    return { allowed: false, status: 503, reason: "CAP_UNAVAILABLE", day, used: null, limit: safeLimit };
  }
  if (used > safeLimit) {
    return {
      allowed: false,
      status: 429,
      reason: "DAILY_CAP_REACHED",
      day,
      used,
      limit: safeLimit,
      retryAfterSeconds: Math.ceil(msUntilNextUtcDay(now) / 1000),
    };
  }
  return { allowed: true, status: 200, day, used, limit: safeLimit };
}

/**
 * The Durable Object: storage is authoritative, and each increment is a single
 * transaction so restarts and concurrency cannot lose or double-count a slot.
 */
export class DailyCap {
  constructor(state) {
    this.state = state;
    this.ready = null;
  }

  async hydrate() {
    if (!this.ready) {
      this.ready = (async () => {
        const stored = await this.state.storage.get("cap");
        if (!stored || !DAY.test(stored.day ?? "") || !Number.isSafeInteger(stored.count)) {
          return { day: null, count: 0 };
        }
        return { day: stored.day, count: stored.count };
      })();
    }
    return this.ready;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/visitor") return this.visitor(url);
    if (url.pathname !== "/increment") return new Response("not found", { status: 404 });
    const day = url.searchParams.get("day") ?? "";
    if (!DAY.test(day)) return new Response("invalid day", { status: 400 });
    await this.hydrate();

    const count = await this.state.storage.transaction(async (txn) => {
      const stored = await txn.get("cap");
      const base = stored && stored.day === day && Number.isSafeInteger(stored.count) ? stored.count : 0;
      const next = base + 1;
      await txn.put("cap", { day, count: next });
      return next;
    });

    return Response.json({ day, count });
  }

  /** Per-visitor counts for one UTC day, keyed by a digest. The map is bounded so a
   * script with many addresses cannot grow storage without limit; the global cap
   * remains the real ceiling. */
  async visitor(url) {
    const day = url.searchParams.get("day") ?? "";
    const key = url.searchParams.get("key") ?? "";
    if (!DAY.test(day)) return new Response("invalid day", { status: 400 });
    if (!/^v:[0-9a-f]{16}$/.test(key)) return new Response("invalid key", { status: 400 });
    const count = await this.state.storage.transaction(async (txn) => {
      const stored = await txn.get("visitors");
      const counts = stored && stored.day === day && stored.counts ? stored.counts : {};
      const next = (counts[key] ?? 0) + 1;
      counts[key] = next;
      const keys = Object.keys(counts);
      if (keys.length > 5000) {
        for (const stale of keys.sort((a, b) => counts[a] - counts[b]).slice(0, keys.length - 5000)) delete counts[stale];
      }
      await txn.put("visitors", { day, counts });
      return next;
    });
    return Response.json({ day, count });
  }
}

/** Bind the injected store to the Worker's Durable Object namespace. */
export function capStoreFrom(env, { binding = "DAILY_CAP" } = {}) {
  return {
    async increment(day) {
      const id = env[binding].idFromName(day);
      const stub = env[binding].get(id);
      const res = await stub.fetch(`https://cap.internal/increment?day=${encodeURIComponent(day)}`, { method: "POST" });
      if (!res.ok) throw new Error(`cap store ${res.status}`);
      const body = await res.json();
      return Number(body.count);
    },
  };
}

/** Replays are static: this asserts a path is outside the capped surface. */
export function isCappedPath(pathname) {
  return pathname === "/api/check";
}
