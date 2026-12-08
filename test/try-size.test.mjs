import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { tryThisSize } from "../web/assets/try-size.mjs";
import { positionLimit } from "../src/live/position-limit.mjs";
import { notionalToTokenRaw } from "../src/sizing.mjs";
import { swapOutHundredths } from "../src/cpmm.mjs";
import { parseDecimal, formatUnitsRounded } from "../src/decimal.mjs";

const bound = { status: "MODELED", usd: "850.89", proceedsUsd: "812.35", floorUsd: "808.35" };

test("a modelled bound offers the size, its proceeds and its floor", () => {
  const offer = tryThisSize({ positionLimit: bound, floor: { lossBps: 500 } });
  assert.equal(offer.ok, true);
  assert.equal(offer.sizeUsd, "850.89");
  assert.equal(offer.size, "$850.89");
  assert.equal(offer.proceeds, "$812.35");
  assert.equal(offer.floor, "$808.35");
  assert.match(offer.summary, /models \$812\.35 of proceeds against a \$808\.35 floor/);
  assert.match(offer.note, /Nothing new was read/);
});

test("a capped, unavailable or missing bound is never a safe maximum", () => {
  const cases = [
    [{ positionLimit: { status: "CHECK_LIMIT_REACHED", usd: "500000.00" } }, "CAPPED"],
    [{ positionLimit: { status: "UNAVAILABLE" } }, "UNVERIFIED"],
    [{ positionLimit: { status: "NO_SIZE_IN_RANGE" } }, "NO_SIZE"],
    [{}, "NO_BOUND"],
    [{ positionLimit: null }, "NO_BOUND"],
  ];
  for (const [result, reason] of cases) {
    const offer = tryThisSize(result);
    assert.equal(offer.ok, false, reason);
    assert.equal(offer.reason, reason);
    assert.ok(offer.message.length > 10);
  }
});

test("a bound without proceeds or floor is refused rather than half-shown", () => {
  assert.equal(tryThisSize({ positionLimit: { status: "MODELED", usd: "10.00", floorUsd: "9.50" } }).reason, "INCOMPLETE");
  assert.equal(tryThisSize({ positionLimit: { status: "MODELED", usd: "10.00", proceedsUsd: "9.60" } }).reason, "INCOMPLETE");
});

test("blank or null numbers are absent, not zero", () => {
  for (const blank of [null, "", "   ", "abc", 0, "0.00", -1]) {
    const offer = tryThisSize({ positionLimit: { status: "MODELED", usd: "10.00", proceedsUsd: blank, floorUsd: "9.50" } });
    assert.equal(offer.ok, false, `proceeds ${JSON.stringify(blank)}`);
    assert.ok(["INCOMPLETE", "INCONSISTENT"].includes(offer.reason));
  }
  assert.equal(tryThisSize({ positionLimit: { status: "MODELED", usd: "", proceedsUsd: "9.60", floorUsd: "9.50" } }).reason, "INCOMPLETE");
});

test("a size under one dollar is not offered", () => {
  assert.equal(tryThisSize({ positionLimit: { status: "MODELED", usd: "0.99", proceedsUsd: "0.95", floorUsd: "0.94" } }).reason, "INCOMPLETE");
});

test("proceeds below the floor are refused as inconsistent", () => {
  assert.equal(tryThisSize({ positionLimit: { status: "MODELED", usd: "10.00", proceedsUsd: "9.40", floorUsd: "9.50" } }).reason, "INCONSISTENT");
});

test("the original checked amount stays tied to the offer, and a sub-cent pass is spelled out", () => {
  const offer = tryThisSize({ positionLimit: { status: "MODELED", usd: "850.89", proceedsUsd: "808.345652", floorUsd: "808.345500" }, amount: { usd: "1000.00" } });
  assert.equal(offer.ok, true);
  assert.equal(offer.original, "$1,000.00");
  assert.match(offer.note, /computed at \$1,000\.00/);
  assert.match(offer.note, /less than a cent wide/);
});

test("the after-withdrawal offer reads the stressed bound, not the current one", () => {
  const offer = tryThisSize({ positionLimit: bound, scenario: { positionLimit: { status: "MODELED", usd: "1200.00", proceedsUsd: "1146.10", floorUsd: "1140.00" } } }, { after: true });
  assert.equal(offer.ok, true);
  assert.equal(offer.size, "$1,200.00");
  assert.match(offer.summary, /After the withdrawal/);
});

test("a stale refusal yields no offer at all", () => {
  const stale = { verdict: "COVERAGE_INCOMPLETE", errors: ["stale token mark: 600s (limit 300s)"], positionLimit: undefined };
  assert.equal(tryThisSize(stale).ok, false);
});

test("the offer module cannot read providers", () => {
  const source = readFileSync(new URL("../web/assets/try-size.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\/api\//);
});

test("at the boundary the modelled cent passes and the next cent fails", () => {
  const fixtures = [
    { reserveToken: 25_182_746_283n, reserveQuote: 36_110_933_628n, tokenDecimals: 6, quoteDecimals: 6, tokenPrice: "1.4345", quotePrice: "1.0002", lossBps: 500n, feeHundredthsBps: 2500n },
    { reserveToken: 1_000_000_000n, reserveQuote: 1_000_000_000n, tokenDecimals: 6, quoteDecimals: 6, tokenPrice: "1", quotePrice: "1", lossBps: 500n, feeHundredthsBps: 2500n },
  ];

  const exact = (input, cents) => {
    const out = swapOutHundredths({ reserveIn: input.reserveToken, reserveOut: input.reserveQuote, amountIn: notionalToTokenRaw(cents * 10_000n, input.tokenPrice, input.tokenDecimals), feeHundredthsBps: input.feeHundredthsBps });
    const q = parseDecimal(input.quotePrice);
    return out * q.num * 1_000_000n / (q.den * 10n ** BigInt(input.quoteDecimals));
  };
  for (const input of fixtures) {
    const result = positionLimit({ ...input, limitCents: 50_000_000n });
    assert.equal(result.status, "MODELED");
    const keep = 10_000n - input.lossBps;
    assert.ok(exact(input, result.cents) >= result.cents * keep, "the modelled cent must pass");
    assert.ok(exact(input, result.cents + 1n) < (result.cents + 1n) * keep, "the next cent must fail");
  }
});

const cksPath = new URL("../fixtures/cks-acceptance.json", import.meta.url);
test("the dated CKS fixture holds at one cent after the withdrawal", { skip: !existsSync(cksPath) }, () => {
  const f = JSON.parse(readFileSync(cksPath, "utf8"));
  const share = { num: BigInt(f.withdrawalBps), den: 10_000n };
  const stressed = {
    reserveToken: BigInt(f.reserves.tokenRaw) * (share.den - share.num) / share.den,
    reserveQuote: BigInt(f.reserves.quoteRaw) * (share.den - share.num) / share.den,
    tokenDecimals: f.decimals.token,
    quoteDecimals: f.decimals.quote,
    tokenPrice: f.marks.token.usd,
    quotePrice: f.marks.quote.usd,
    lossBps: BigInt(f.lossBps),
    feeHundredthsBps: BigInt(f.feeBps * 100),
  };
  const exact = (cents) => {
    const out = swapOutHundredths({
      reserveIn: stressed.reserveToken, reserveOut: stressed.reserveQuote,
      amountIn: notionalToTokenRaw(cents * 10_000n, stressed.tokenPrice, stressed.tokenDecimals),
      feeHundredthsBps: stressed.feeHundredthsBps,
    });
    const q = parseDecimal(stressed.quotePrice);
    return out * q.num * 1_000_000n / (q.den * 10n ** BigInt(stressed.quoteDecimals));
  };
  const result = positionLimit({ ...stressed, limitCents: 50_000_000n });
  assert.equal(result.status, "MODELED");
  assert.equal(result.cents, BigInt(f.expected.boundCents), "the bound is $850.89");
  assert.equal(result.usdOut.toString(), f.expected.atBound.proceedsMicroUsd);
  assert.ok(result.usdOut >= 85_089n * 9500n, "the bound clears its own floor");
  const above = exact(85_090n);
  assert.equal(above.toString(), f.expected.aboveBound.proceedsMicroUsd);
  assert.ok(above < 85_090n * 9500n, "$850.90 fails at full precision");
  assert.equal(exact(85_089n).toString(), f.expected.atBound.proceedsMicroUsd);
  // the dated current and stressed figures, for the record
  const current = {
    reserveToken: BigInt(f.reserves.tokenRaw), reserveQuote: BigInt(f.reserves.quoteRaw),
    tokenDecimals: f.decimals.token, quoteDecimals: f.decimals.quote,
    tokenPrice: f.marks.token.usd, quotePrice: f.marks.quote.usd,
  };
  const at = (input) => {
    const out = swapOutHundredths({ reserveIn: input.reserveToken, reserveOut: input.reserveQuote, amountIn: notionalToTokenRaw(100_000n * 10_000n, input.tokenPrice, input.tokenDecimals), feeHundredthsBps: BigInt(f.feeBps * 100) });
    const q = parseDecimal(input.quotePrice);
    return formatUnitsRounded(out * q.num * 1_000_000n / (q.den * 10n ** BigInt(input.quoteDecimals)), 6, 2);
  };
  assert.equal(at(current), f.expected.currentProceedsUsd);
  assert.equal(at(stressed), f.expected.stressedProceedsUsd);
});
