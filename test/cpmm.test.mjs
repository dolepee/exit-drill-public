import test from "node:test";
import assert from "node:assert/strict";
import { swapOut, invariant } from "../src/cpmm.mjs";

// Two recorded Raydium CPMM swaps, both directions, read from the pool's own
// pre-balances. The model must reproduce them to within 0.05 bps.
const recorded = [
  // USDC in, token out
  { slot: 478224497, reserveIn: 241036075897n, reserveOut: 81882757523519n, amountIn: 44887823n, actual: 15208027789n },
  // token in, USDC out
  { slot: 478221845, reserveIn: 81888339575163n, reserveOut: 241019178078n, amountIn: 11277000000n, actual: 33103556n },
];

test("recorded settlements reproduce within 0.05 bps", () => {
  for (const s of recorded) {
    const predicted = swapOut({ reserveIn: s.reserveIn, reserveOut: s.reserveOut, amountIn: s.amountIn, feeBps: 25n });
    const residualBps = Number(((s.actual - predicted) * 10_000n * 10_000n) / s.actual) / 10_000;
    assert.ok(Math.abs(residualBps) < 0.05, `slot ${s.slot}: residual ${residualBps} bps`);
  }
});

test("a 25 bps pool pays less than an unfee'd curve", () => {
  const args = { reserveIn: 160959383766663n, reserveOut: 661057243105n, amountIn: 1000000000000n };
  const withFee = swapOut({ ...args, feeBps: 25n });
  const without = swapOut({ ...args, feeBps: 0n });
  assert.ok(withFee < without);
});

test("output is monotone in input and never exceeds the reserve", () => {
  const base = { reserveIn: 160959383766663n, reserveOut: 661057243105n };
  let previous = 0n;
  for (const amountIn of [1n, 10n ** 12n, 10n ** 14n, 10n ** 16n]) {
    const out = swapOut({ ...base, amountIn, feeBps: 25n });
    assert.ok(out >= previous, "output must not fall as input rises");
    assert.ok(out < base.reserveOut, "output must stay below the reserve");
    previous = out;
  }
});

test("a fee-paying swap increases the invariant", () => {
  const reserveIn = 160959383766663n;
  const reserveOut = 661057243105n;
  const amountIn = 10n ** 12n;
  const out = swapOut({ reserveIn, reserveOut, amountIn, feeBps: 25n });
  assert.ok(invariant(reserveIn + amountIn, reserveOut - out) > invariant(reserveIn, reserveOut));
});

test("swapping zero is a no-op, negative input is rejected", () => {
  assert.equal(swapOut({ reserveIn: 5n, reserveOut: 7n, amountIn: 0n, feeBps: 25n }), 0n);
  assert.throws(() => swapOut({ reserveIn: 5n, reserveOut: 7n, amountIn: -1n, feeBps: 25n }));
});
