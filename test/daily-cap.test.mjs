import test from "node:test";
import assert from "node:assert/strict";
import { enforceDailyCap, utcDayKey, msUntilNextUtcDay, isCappedPath, DEFAULT_DAILY_LIMIT, DailyCap, normaliseLimit } from "../web/adapters/daily-cap.mjs";
import worker from "../web/adapters/worker.mjs";

const NOON = Date.parse("2026-12-07T12:00:00Z");

function storeStub({ fail = false, start = 0 } = {}) {
  const perDay = new Map();
  return {
    async increment(day) {
      if (fail) throw new Error("durable object unavailable");
      const next = (perDay.get(day) ?? start) + 1;
      perDay.set(day, next);
      return next;
    },
  };
}

test("requests under the limit are allowed and counted", async () => {
  const store = storeStub();
  const first = await enforceDailyCap({ store, limit: 3, now: NOON });
  await enforceDailyCap({ store, limit: 3, now: NOON });
  const third = await enforceDailyCap({ store, limit: 3, now: NOON });
  assert.equal(first.allowed, true);
  assert.equal(third.allowed, true);
  assert.equal(third.used, 3);
});

test("the request that exceeds the limit is refused with 429 and a retry hint", async () => {
  const store = storeStub({ start: 3 });
  const capped = await enforceDailyCap({ store, limit: 3, now: NOON });
  assert.equal(capped.allowed, false);
  assert.equal(capped.status, 429);
  assert.equal(capped.reason, "DAILY_CAP_REACHED");
  assert.equal(capped.retryAfterSeconds, Math.ceil(msUntilNextUtcDay(NOON) / 1000));
});

test("the cap is per UTC day, so it resets at midnight", async () => {
  const store = storeStub();
  const lateNight = Date.parse("2026-12-07T23:59:00Z");
  const afterMidnight = Date.parse("2026-12-08T00:00:30Z");
  assert.equal(utcDayKey(lateNight), "2026-12-07");
  assert.equal(utcDayKey(afterMidnight), "2026-12-08");
  const dayOne = await enforceDailyCap({ store, limit: 1, now: lateNight });
  const dayOneAgain = await enforceDailyCap({ store, limit: 1, now: lateNight });
  const dayTwo = await enforceDailyCap({ store, limit: 1, now: afterMidnight });
  assert.equal(dayOne.allowed, true);
  assert.equal(dayOneAgain.allowed, false);
  assert.equal(dayTwo.allowed, true, "a new UTC day gets a fresh allowance");
});

test("an unavailable counter fails closed and says so", async () => {
  const capped = await enforceDailyCap({ store: storeStub({ fail: true }), limit: 10, now: NOON });
  assert.equal(capped.allowed, false);
  assert.equal(capped.status, 503);
  assert.equal(capped.reason, "CAP_UNAVAILABLE");
});

test("only /api/check is metered", () => {
  assert.equal(isCappedPath("/api/check"), true);
  assert.equal(isCappedPath("/rescue"), false);
  assert.equal(isCappedPath("/"), false);
  assert.equal(isCappedPath("/fixtures/rescue.json"), false);
});

test("a spent cap does not take the replays down", async () => {
  const assets = { fetch: async () => new Response("static replay", { status: 200 }) };
  const cap = {
    idFromName: (name) => name,
    get: () => ({ fetch: async () => Response.json({ count: DEFAULT_DAILY_LIMIT + 1 }) }),
  };
  const env = { ASSETS: assets, DAILY_CAP: cap, SOLANA_RPC_URL: "https://rpc.invalid" };

  const replay = await worker.fetch(new Request("https://exit.example/rescue"), env);
  assert.equal(replay.status, 200);
  assert.equal(await replay.text(), "static replay");

  const check = await worker.fetch(new Request("https://exit.example/api/check?mint=So11111111111111111111111111111111111111112&size=10&lossBps=500"), env);
  assert.equal(check.status, 429);
  const body = await check.json();
  assert.equal(body.error, "DAILY_CAP_REACHED");
  assert.ok(Number(check.headers.get("retry-after")) > 0);
});

test("a missing cap binding fails closed rather than spending providers", async () => {
  const env = { ASSETS: { fetch: async () => new Response("ok") }, SOLANA_RPC_URL: "https://rpc.invalid" };
  const check = await worker.fetch(new Request("https://exit.example/api/check?mint=So11111111111111111111111111111111111111112&size=10&lossBps=500"), env);
  assert.equal(check.status, 503);
  assert.equal((await check.json()).error, "CAP_UNAVAILABLE");
});

test("concurrent requests cannot both take the last slot", async () => {
  const storage = persistentStorage();
  const cap = new DailyCap({ storage });
  const [a, b] = await Promise.all([
    cap.fetch(new Request("https://cap.internal/increment?day=2026-12-07")).then((r) => r.json()),
    cap.fetch(new Request("https://cap.internal/increment?day=2026-12-07")).then((r) => r.json()),
  ]);
  assert.deepEqual([a.count, b.count].sort((x, y) => x - y), [1, 2]);

  // With a limit of one, exactly one of two concurrent callers is allowed.
  const store = {
    n: 0,
    async increment() {
      const next = ++this.n;
      await new Promise((r) => setImmediate(r));
      return next;
    },
  };
  const results = await Promise.all([
    enforceDailyCap({ store, limit: 1, now: NOON }),
    enforceDailyCap({ store, limit: 1, now: NOON }),
  ]);
  assert.equal(results.filter((r) => r.allowed).length, 1, "exactly one request may pass");
  assert.equal(results.filter((r) => r.status === 429).length, 1);
});

test("a missing cap refuses before any provider is read", async () => {
  let providerReads = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { providerReads += 1; throw new Error("provider touched"); };
  try {
    const env = { ASSETS: { fetch: async () => new Response("ok") }, SOLANA_RPC_URL: "https://rpc.invalid" };
    const res = await worker.fetch(new Request("https://exit.example/api/check?mint=So11111111111111111111111111111111111111112&size=10&lossBps=500"), env);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "CAP_UNAVAILABLE");
    assert.equal(providerReads, 0, "no provider call may happen when the cap is unavailable");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("static replay routes never touch the cap", async () => {
  let capCalls = 0;
  const cap = {
    idFromName: (n) => n,
    get: () => ({ fetch: async () => { capCalls += 1; return Response.json({ count: 1 }); } }),
  };
  let assetCalls = 0;
  const env = { ASSETS: { fetch: async () => { assetCalls += 1; return new Response("replay"); } }, DAILY_CAP: cap };
  for (const path of ["/", "/rescue", "/method", "/fixtures/rescue.json"]) {
    const res = await worker.fetch(new Request(`https://exit.example${path}`), env);
    assert.equal(res.status, 200);
  }
  assert.equal(capCalls, 0, "static routes must bypass the counter");
  assert.equal(assetCalls, 4);
});

function persistentStorage() {
  let value = null;
  let queue = Promise.resolve();
  return {
    get raw() { return value; },
    async get() { return value; },
    async put(_k, v) { value = v; },
    // the durable object's transaction: serialised read-modify-write
    transaction(fn) {
      const run = queue.then(() => fn(this));
      queue = run.catch(() => {});
      return run;
    },
  };
}

test("a restarted instance continues from the persisted count", async () => {
  const storage = persistentStorage();
  const first = new DailyCap({ storage });
  const a = await (await first.fetch(new Request("https://cap.internal/increment?day=2026-12-07"))).json();
  const b = await (await first.fetch(new Request("https://cap.internal/increment?day=2026-12-07"))).json();
  assert.deepEqual([a.count, b.count], [1, 2]);

  // process restarts: a brand new object over the same storage must not reopen the day
  const second = new DailyCap({ storage });
  const c = await (await second.fetch(new Request("https://cap.internal/increment?day=2026-12-07"))).json();
  assert.equal(c.count, 3, "storage is authoritative across restarts");
  assert.equal(storage.raw.count, 3);
});

test("a new UTC day starts from zero even with a persisted count", async () => {
  const storage = persistentStorage();
  const cap = new DailyCap({ storage });
  await cap.fetch(new Request("https://cap.internal/increment?day=2026-12-07"));
  const nextDay = await (await cap.fetch(new Request("https://cap.internal/increment?day=2026-12-08"))).json();
  assert.equal(nextDay.count, 1);
});

test("concurrent requests on a fresh instance each get their own slot", async () => {
  const storage = persistentStorage();
  const cap = new DailyCap({ storage });
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    cap.fetch(new Request("https://cap.internal/increment?day=2026-12-07")).then((r) => r.json())));
  assert.deepEqual(results.map((r) => r.count).sort((x, y) => x - y), [1, 2, 3, 4, 5]);
  assert.equal(storage.raw.count, 5);
});

test("an invalid limit is a configuration fault, not NaN", async () => {
  for (const limit of ["abc", -1, 0, 1.5, NaN, Infinity]) {
    const capped = await enforceDailyCap({ store: storeStub(), limit, now: NOON });
    assert.equal(capped.allowed, false, `limit ${String(limit)}`);
    assert.equal(capped.status, 503);
    assert.equal(capped.reason, "CAP_MISCONFIGURED");
  }
  assert.equal(normaliseLimit("250"), 250);
  assert.equal(normaliseLimit(undefined), DEFAULT_DAILY_LIMIT);
});

test("a corrupt persisted count is refused rather than trusted", async () => {
  const storage = persistentStorage();
  await storage.put("cap", { day: "2026-12-07", count: "many" });
  const capped = { increment: async () => Number(undefined) };
  const result = await enforceDailyCap({ store: capped, limit: 10, now: NOON });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "CAP_UNAVAILABLE");
});

test("an invalid day is rejected by the durable object", async () => {
  const cap = new DailyCap({ storage: persistentStorage() });
  const res = await cap.fetch(new Request("https://cap.internal/increment?day=yesterday"));
  assert.equal(res.status, 400);
});
