import test from "node:test";
import assert from "node:assert/strict";
import { shouldAskRaydium, mergeCandidates, cpmmOnly, classifyFailures } from "../src/live/candidates.mjs";
import { CPMM_PROGRAM, discover } from "../src/live/discovery.mjs";

test("the fallback is bounded to the one case that needs it", () => {
  assert.equal(shouldAskRaydium({ source: "coingecko", verifiedCount: 0, alreadyAsked: false }), true);
  assert.equal(shouldAskRaydium({ source: "coingecko", verifiedCount: 1, alreadyAsked: false }), false);
  assert.equal(shouldAskRaydium({ source: "raydium", verifiedCount: 0, alreadyAsked: false }), false);
  assert.equal(shouldAskRaydium({ source: "coingecko", verifiedCount: 0, alreadyAsked: true }), false);
  assert.equal(shouldAskRaydium({ source: "coingecko", verifiedCount: 0, alreadyAsked: false, providers: { raydium: false } }), false);
});

test("candidates are deduped by address, and a programId row wins", () => {
  const merged = mergeCandidates(
    [{ pool: "A", programId: null, dex: "raydium" }, { pool: "B", programId: null }],
    [{ pool: "A", programId: CPMM_PROGRAM }, { pool: "C", programId: CPMM_PROGRAM }],
  );
  assert.deepEqual(merged.map((c) => c.pool), ["A", "B", "C"]);
  assert.equal(merged.find((c) => c.pool === "A").programId, CPMM_PROGRAM);
});

test("only CPMM rows are taken from the Raydium listing", () => {
  const rows = [
    { pool: "x", programId: CPMM_PROGRAM },
    { pool: "y", programId: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8" },
    { pool: "z", programId: null },
  ];
  assert.deepEqual(cpmmOnly(rows).map((r) => r.pool), ["x"]);
});

test("a different owner is not an unverified CPMM pool", () => {
  const { wrongProgram, unverified } = classifyFailures([
    { address: "v4", error: "pool v4: not a CPMM pool" },
    { address: "vault", error: "pool vault: token account owner is not the legacy SPL token program" },
    { address: "slot", error: "pool slot: final batch returned no positive slot" },
    { address: "ok" },
  ]);
  assert.deepEqual(wrongProgram.map((p) => p.address), ["v4"]);
  assert.deepEqual(unverified.map((p) => p.address), ["vault", "slot"]);
});

test("the label problem reproduces: generic raydium rows stop the chain before Raydium is asked", async () => {
  const mint = "NOSMINT111111111111111111111111111111111111";
  const raydiumPool = "CPMMpool1111111111111111111111111111111111";
  const calls = [];
  const res = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("coingecko")) {
      return res({ data: [
        { attributes: { address: "V4poolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", reserve_in_usd: 90000 }, relationships: { dex: { data: { id: "raydium" } } } },
        { attributes: { address: "V4poolBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", reserve_in_usd: 40000 }, relationships: { dex: { data: { id: "raydium" } } } },
      ] });
    }
    if (String(url).includes("raydium")) {
      return res({ data: { count: 1, data: [{ id: raydiumPool, programId: CPMM_PROGRAM, tvl: 12000, mintA: { address: mint } }] } });
    }
    return res({}, 429);
  };
  const out = await discover({ mint, fetchImpl, coinGecko: { apiKey: "test", base: "https://api.coingecko.com/api/v3" }, providers: { geckoterminal: false } });
  // The defect: candidates are the unclassifiable V4 rows and Raydium was never asked.
  assert.equal(out.source, "coingecko");
  assert.equal(out.candidates.length, 2);
  assert.ok(out.candidates.every((c) => c.programId === null));
  assert.equal(calls.some((u) => u.includes("raydium")), false);
  // Which is exactly the state `shouldAskRaydium` then rescues with one bounded call.
  assert.equal(shouldAskRaydium({ source: out.source, verifiedCount: 0, alreadyAsked: false }), true);
});

test("a venue that is not a CPMM pool is not labelled Raydium CPMM", async () => {
  const { venueLabelFor } = await import("../src/live/check.mjs");
  assert.equal(venueLabelFor("pool ABC: not a CPMM pool"), "Not a CPMM pool");
  assert.equal(venueLabelFor("pool ABC: vault owner is not the legacy SPL token program"), "Raydium CPMM");
  assert.equal(venueLabelFor("pool ABC: final batch returned no positive slot"), "Raydium CPMM");
  assert.equal(venueLabelFor("pool ABC: account missing"), "Unverified pool");
});

test("unmodelled Raydium programs are reported as listings, never verified quotes", async () => {
  const { unmodeledRaydiumCoverage } = await import("../src/live/candidates.mjs");
  const result = unmodeledRaydiumCoverage([
    { programId: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK" },
    { programId: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK" },
    { programId: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8" },
    { dex: "raydium" },
  ]);
  assert.deepEqual(result, [
    "Raydium's index reports a Raydium AMM v4 pool for this token; Exit Drill did not model that pool",
    "Raydium's index reports a Raydium CLMM pool for this token; Exit Drill did not model that pool",
  ]);
});
