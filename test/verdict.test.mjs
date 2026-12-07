import test from "node:test";
import assert from "node:assert/strict";
import { decideExit, VERDICT } from "../src/verdict.mjs";

const floor = 6_650_000_000n;

test("PASS when the primary venue clears the limit", () => {
  const d = decideExit({ primary: { venue: "Raydium", usdRaw: 7_000_000_000n }, alternate: null, floorRaw: floor });
  assert.equal(d.verdict, VERDICT.PASS);
  assert.equal(d.shortfall, 0n);
});

test("RESCUED when the primary misses and a verified route clears", () => {
  const d = decideExit({
    primary: { venue: "Raydium", usdRaw: 6_591_840_000n },
    alternate: { venue: "Meteora", usdRaw: 6_925_610_000n, verified: true },
    floorRaw: floor,
  });
  assert.equal(d.verdict, VERDICT.RESCUED);
  assert.equal(d.shortfall, floor - 6_591_840_000n);
});

test("FAIL when neither route clears", () => {
  const d = decideExit({
    primary: { venue: "Raydium", usdRaw: 6_591_840_000n },
    alternate: { venue: "Meteora", usdRaw: 6_400_000_000n, verified: true },
    floorRaw: floor,
  });
  assert.equal(d.verdict, VERDICT.FAIL);
});

test("COVERAGE_INCOMPLETE when there is no second route", () => {
  const d = decideExit({ primary: { venue: "Raydium", usdRaw: 6_591_840_000n }, alternate: null, floorRaw: floor });
  assert.equal(d.verdict, VERDICT.COVERAGE_INCOMPLETE);
});

test("COVERAGE_INCOMPLETE when the second route cannot be verified", () => {
  const d = decideExit({
    primary: { venue: "Raydium", usdRaw: 6_591_840_000n },
    alternate: { venue: "Meteora", usdRaw: 6_925_610_000n, verified: false },
    floorRaw: floor,
  });
  assert.equal(d.verdict, VERDICT.COVERAGE_INCOMPLETE);
});

test("an unverifiable rescue is never reported as a fail", () => {
  const d = decideExit({
    primary: { venue: "Raydium", usdRaw: 1n },
    alternate: { venue: "Meteora", usdRaw: 6_925_610_000n, verified: false },
    floorRaw: floor,
  });
  assert.notEqual(d.verdict, VERDICT.FAIL);
});
