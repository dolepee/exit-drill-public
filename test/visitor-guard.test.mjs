import test from "node:test";
import assert from "node:assert/strict";
import { foreignRequestReason, visitorKey, guardCheckRequest, normaliseVisitorLimit } from "../web/adapters/visitor-guard.mjs";
import worker from "../web/adapters/worker.mjs";

const SITE = "https://exit-drill.dolepee.com";
const day = "2026-12-08";

function request(headers = {}, url = SITE + "/api/check?mint=x&size=100&lossBps=500") {
  return new Request(url, { headers });
}
const same = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", origin: SITE, referer: SITE + "/check/" };

function counters() {
  const state = { cap: 0, visitor: 0, provider: 0 };
  const stores = {
    cap: { increment: async () => ++state.cap },
    visitors: { increment: async () => ++state.visitor },
  };
  return { state, stores };
}

test("origin gate refuses what a foreign page can send", () => {
  assert.equal(foreignRequestReason(request({ "sec-fetch-site": "cross-site" }), SITE), "CROSS_SITE_FETCH_METADATA");
  assert.equal(foreignRequestReason(request({ "sec-fetch-site": "same-site" }), SITE), "CROSS_SITE_FETCH_METADATA");
  assert.equal(foreignRequestReason(request({ "sec-fetch-mode": "no-cors" }), SITE), "NO_CORS_BEACON");
  assert.equal(foreignRequestReason(request({ "sec-fetch-dest": "image" }), SITE), "ELEMENT_BEACON");
  assert.equal(foreignRequestReason(request({ origin: "https://evil.example" }), SITE), "FOREIGN_ORIGIN");
  assert.equal(foreignRequestReason(request({ referer: "https://evil.example/x" }), SITE), "FOREIGN_REFERER");
  assert.equal(foreignRequestReason(request({ referer: "not a url" }), SITE), "INVALID_REFERER");
  assert.equal(foreignRequestReason(request(same), SITE), null);
  assert.equal(foreignRequestReason(request(), SITE), null);
});

test("visitor key is a digest, never the address", async () => {
  const r = request({ ...same, "cf-connecting-ip": "203.0.113.7" });
  const key = await visitorKey({ request: r, salt: "pepper", day });
  assert.match(key, /^v:[0-9a-f]{16}$/);
  assert.ok(!key.includes("203.0.113"));
  const again = await visitorKey({ request: r, salt: "pepper", day });
  assert.equal(key, again);
  assert.notEqual(key, await visitorKey({ request: r, salt: "pepper", day: "2026-12-09" }));
  assert.notEqual(key, await visitorKey({ request: r, salt: "other", day }));
  const forwarded = request({ ...same, "x-forwarded-for": "198.51.100.9, 10.0.0.1" });
  assert.equal(await visitorKey({ request: forwarded, salt: "pepper", day }), null);
  assert.equal(await visitorKey({ request: request(same), salt: "pepper", day }), null);
  assert.equal(await visitorKey({ request: request({ ...same, "cf-connecting-ip": "203.0.113.7" }), salt: "", day }), null);
});

test("cross-site is refused before any allowance or provider read", async () => {
  const { state, stores } = counters();
  const verdict = await guardCheckRequest({
    request: request({ "sec-fetch-site": "cross-site", "cf-connecting-ip": "203.0.113.7" }),
    siteOrigin: SITE, salt: "pepper", day, stores, capLimit: 200, visitorLimit: 6,
  });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.status, 403);
  assert.equal(verdict.error, "CROSS_SITE_REQUEST");
  assert.deepEqual(state, { cap: 0, visitor: 0, provider: 0 });
});

test("a normal visitor is metered once in both buckets", async () => {
  const { state, stores } = counters();
  const verdict = await guardCheckRequest({
    request: request({ ...same, "cf-connecting-ip": "203.0.113.7" }),
    siteOrigin: SITE, salt: "pepper", day, stores, capLimit: 200, visitorLimit: 6,
  });
  assert.equal(verdict.allowed, true);
  assert.deepEqual(state, { cap: 1, visitor: 1, provider: 0 });
});

test("the per-visitor limit stops the seventh request without touching the global cap", async () => {
  const { state, stores } = counters();
  const args = { siteOrigin: SITE, salt: "pepper", day, stores, capLimit: 200, visitorLimit: 6 };
  const r = () => request({ ...same, "cf-connecting-ip": "203.0.113.7" });
  for (let i = 0; i < 6; i++) assert.equal((await guardCheckRequest({ ...args, request: r() })).allowed, true);
  const seventh = await guardCheckRequest({ ...args, request: r() });
  assert.equal(seventh.allowed, false);
  assert.equal(seventh.status, 429);
  assert.equal(seventh.error, "VISITOR_LIMIT_REACHED");
  assert.equal(state.cap, 6, "cap must not move on a visitor refusal");
  assert.equal(state.visitor, 7);
});

test("the 200/day backstop still refuses after the last slot", async () => {
  const { state, stores } = counters();
  const args = { siteOrigin: SITE, salt: "pepper", day, stores, capLimit: 3, visitorLimit: 100 };
  const r = () => request({ ...same, "cf-connecting-ip": "203.0.113.7" });
  for (let i = 0; i < 3; i++) assert.equal((await guardCheckRequest({ ...args, request: r() })).allowed, true);
  const fourth = await guardCheckRequest({ ...args, request: r() });
  assert.equal(fourth.allowed, false);
  assert.equal(fourth.error, "DAILY_CAP_REACHED");
  assert.equal(state.cap, 4);
});

test("missing salt keeps the checker working and stores no visitor key", async () => {
  const { state, stores } = counters();
  const verdict = await guardCheckRequest({
    request: request({ ...same, "cf-connecting-ip": "203.0.113.7" }),
    siteOrigin: SITE, salt: null, day, stores, capLimit: 200, visitorLimit: 6,
  });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.visitorLimited, false);
  assert.deepEqual(state, { cap: 1, visitor: 0, provider: 0 });
});

test("misconfiguration and store failure fail closed without spending anything", async () => {
  const r = () => request({ ...same, "cf-connecting-ip": "203.0.113.7" });
  const bad = await guardCheckRequest({ request: r(), siteOrigin: SITE, salt: "pepper", day, stores: counters().stores, capLimit: 200, visitorLimit: 0 });
  assert.equal(bad.status, 503);
  const badCap = await guardCheckRequest({ request: r(), siteOrigin: SITE, salt: "pepper", day, stores: counters().stores, capLimit: Number.NaN, visitorLimit: 6 });
  assert.equal(badCap.error, "CAP_MISCONFIGURED");
  const failing = {
    cap: { increment: async () => { throw new Error("down"); } },
    visitors: { increment: async () => 1 },
  };
  const down = await guardCheckRequest({ request: r(), siteOrigin: SITE, salt: "pepper", day, stores: failing, capLimit: 200, visitorLimit: 6 });
  assert.equal(down.status, 503);
  assert.equal(down.error, "CAP_UNAVAILABLE");
  assert.equal(normaliseVisitorLimit(undefined), 6);
  assert.equal(normaliseVisitorLimit("4"), 4);
  assert.equal(normaliseVisitorLimit(-1), null);
});

test("the worker refuses a cross-site check before the handler runs", async () => {
  const state = { cap: 0, visitor: 0, assets: 0, provider: 0 };
  const stub = (path) => ({
    fetch: async () => {
      if (path === "check") { state.provider++; if (state.provider > 0) throw new Error("provider must not run"); }
      return Response.json({ count: ++state.cap });
    },
  });
  const env = {
    SOLANA_RPC_URL: "https://rpc.invalid",
    VISITOR_SALT: "pepper",
    ASSETS: { fetch: async () => { state.assets++; return new Response("asset"); } },
    DAILY_CAP: {
      idFromName: (name) => name,
      get: (id) => ({ fetch: async (url) => { state.visitor++; return Response.json({ count: state.visitor }); } }),
    },
  };
  const res = await worker.fetch(new Request(SITE + "/api/check?mint=nosXBVoaCTtYdLvKY6Csb4AC8JCdQKKAaWYtx2ZMoo7&size=100&lossBps=500", {
    headers: { "sec-fetch-site": "cross-site", "cf-connecting-ip": "203.0.113.7" },
  }), env);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "CROSS_SITE_REQUEST");
  assert.equal(state.visitor, 0);
  assert.equal(state.cap, 0);
  assert.equal(state.provider, 0);
});

test("a legitimate site request uses one shared UTC day for both worker buckets", async () => {
  const calls = [];
  const env = { VISITOR_SALT: "pepper", DAILY_CAP: {
    idFromName: (name) => name,
    get: (id) => ({ fetch: async (url) => {
      const target = new URL(url);
      calls.push([id, target.pathname, target.searchParams.get("day")]);
      return Response.json({ count: target.pathname === "/visitor" ? 1 : 201 });
    } }),
  }};
  const result = await worker.fetch(new Request(SITE + "/api/check?mint=nosXBVoaCTtYdLvKY6Csb4AC8JCdQKKAaWYtx2ZMoo7&size=100&lossBps=500", {
    headers: { ...same, "cf-connecting-ip": "203.0.113.7" },
  }), env);
  assert.equal(result.status, 429);
  const body = await result.json();
  assert.equal(body.error, "DAILY_CAP_REACHED");
  assert.deepEqual(calls, [[body.day,"/visitor",body.day],[body.day,"/increment",body.day]]);
});
