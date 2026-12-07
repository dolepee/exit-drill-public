import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { positionCheck } from "../src/sizing.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(join(here, "..", "fixtures", "historical-replay.json"), "utf8"));
const TOLERANCE = 50_000n; // $0.05

test("the withdrawal removed 52.66% of both sides", () => {
  const { before, after } = fixture.reserves;
  for (const side of ["tokenRaw", "quoteRaw"]) {
    const removed = Number((BigInt(before[side]) - BigInt(after[side])) * 1_000_000n / BigInt(before[side])) / 1_000_000;
    assert.ok(Math.abs(removed - 0.5266) < 0.0001, `${side}: ${removed}`);
  }
});

test("both reference marks reproduce the supplied proceeds", () => {
  const cases = [
    ["primaryMark", fixture.marks.primary.price],
    ["poolSpot", fixture.marks.poolSpot.price],
  ];
  for (const [key, mark] of cases) {
    const expected = fixture.reference[key];
    for (const state of ["before", "after"]) {
      const reserves = fixture.reserves[state];
      const result = positionCheck({
        notionalRawUsd: 20_000_000_000n,
        mark,
        reserveToken: BigInt(reserves.tokenRaw),
        reserveUsd: BigInt(reserves.quoteRaw),
        feeBps: BigInt(expected.feeBps),
        limitBps: fixture.limitBps,
      });
      const target = BigInt(state === "before" ? expected.beforeRaw : expected.afterRaw);
      const delta = result.proceeds - target;
      assert.ok((delta < 0n ? -delta : delta) <= TOLERANCE, `${key}/${state}: delta ${delta}`);
    }
  }
});

test("the two marks differ, and the primary mark is the conservative one", () => {
  const reserves = fixture.reserves.after;
  const atPrimary = positionCheck({ notionalRawUsd: 20_000_000_000n, mark: fixture.marks.primary.price, reserveToken: BigInt(reserves.tokenRaw), reserveUsd: BigInt(reserves.quoteRaw), feeBps: 25n, limitBps: fixture.limitBps });
  const atSpot = positionCheck({ notionalRawUsd: 20_000_000_000n, mark: fixture.marks.poolSpot.price, reserveToken: BigInt(reserves.tokenRaw), reserveUsd: BigInt(reserves.quoteRaw), feeBps: 25n, limitBps: fixture.limitBps });
  assert.ok(atPrimary.proceeds < atSpot.proceeds, "a higher mark buys fewer tokens, so proceeds fall");
});
