import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  netReserves, measuredShare, shareIsProportional, applyShare,
  lpShareFromAccounts, userShare, stressScenario,
} from "../src/stress/withdrawal.mjs";

const read = (p) => JSON.parse(readFileSync(new URL(`../fixtures/${p}`, import.meta.url), "utf8"));
const snapshot = read("same-slot-rescue-accounts.json");
const scenario = read("stress-scenarios.json");
const historical = read("historical-replay.json");
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MINT = snapshot.proof.baseMint ?? "3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG";

function reservesFromSnapshot() {
  const { feeHundredthsBps, reserves } = netReserves({
    poolStateBase64: snapshot.accounts[snapshot.raydium_id].data[0],
    vaultBase64s: snapshot.raydium.vaults.map((key) => snapshot.accounts[key].data[0]),
    configBase64: snapshot.accounts[snapshot.raydium.config].data[0],
  });
  const index = snapshot.raydium.mints.indexOf(MINT);
  assert.ok(index >= 0, "the pool must hold the requested mint");
  return { feeHundredthsBps, reserves: [reserves[index], reserves[1 - index]] };
}

test("the saved snapshot reproduces both saved outputs from its own bytes", () => {
  const { feeHundredthsBps, reserves } = reservesFromSnapshot();
  assert.equal(feeHundredthsBps, 2500n);
  const share = { num: BigInt(scenario.withdrawal.share.num), den: BigInt(scenario.withdrawal.share.den) };
  const result = stressScenario({ reserves, amountIn: BigInt(scenario.inputRaw), feeHundredthsBps, share });
  assert.equal(result.before.out.toString(), scenario.expected.baselineRaw);
  assert.equal(result.after.out.toString(), scenario.expected.stressedRaw);
  assert.ok(result.after.out < result.before.out);
});

test("the measured share comes from a proportional burn on the same pool", () => {
  const before = historical.reserves.before;
  const after = historical.reserves.after;
  const token = measuredShare(BigInt(before.tokenRaw), BigInt(after.tokenRaw));
  const quote = measuredShare(BigInt(before.quoteRaw), BigInt(after.quoteRaw));
  assert.ok(token.ok && quote.ok);
  // The reduced fractions differ by floor rounding, so compare the measured share.
  const removedPerMillion = (share) => 1_000_000n - (share.den - share.num) * 1_000_000n / share.den;
  assert.ok(removedPerMillion(token.share) >= 526_590n && removedPerMillion(token.share) <= 526_650n);
  assert.ok(removedPerMillion(quote.share) >= 526_590n && removedPerMillion(quote.share) <= 526_650n);
  const spread = token.remainingPerMillion > quote.remainingPerMillion ? token.remainingPerMillion - quote.remainingPerMillion : quote.remainingPerMillion - token.remainingPerMillion;
  assert.ok(spread <= 2n, `remaining shares differ by ${spread} per million`);
  const proportional = shareIsProportional([
    [BigInt(before.tokenRaw), BigInt(after.tokenRaw)],
    [BigInt(before.quoteRaw), BigInt(after.quoteRaw)],
  ]);
  assert.equal(proportional.ok, true);
});

test("a one-sided move is not a withdrawal", () => {
  const result = shareIsProportional([[1000n, 400n], [1000n, 990n]]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "NOT_A_PROPORTIONAL_WITHDRAWAL");
});

test("an LP fraction is refused unless identity, ownership and supply reconcile", () => {
  const mint = "ABuX9ddQpXps92PyMxeuWimTeeCyL4WD176P9AZhpxm2";
  const account = { mint, owner: TOKEN_PROGRAM, amount: 100n };
  const cases = [
    [{ poolLpMint: mint, lpMint: mint, supply: 0, accounts: [account] }, "LP_SUPPLY_EMPTY"],
    [{ poolLpMint: mint, lpMint: mint, supply: undefined, accounts: [account] }, "LP_SUPPLY_MISSING"],
    [{ poolLpMint: mint, lpMint: "So11111111111111111111111111111111111111112", supply: 1000, accounts: [account] }, "LP_MINT_MISMATCH"],
    [{ poolLpMint: mint, lpMint: mint, supply: 1000, accounts: [] }, "LP_ACCOUNTS_MISSING"],
    [{ poolLpMint: mint, lpMint: mint, supply: 1000, accounts: [{ ...account, mint: "other" }] }, "LP_ACCOUNT_MINT_MISMATCH"],
    [{ poolLpMint: mint, lpMint: mint, supply: 1000, accounts: [{ ...account, owner: "not-a-token-program" }] }, "LP_ACCOUNT_NOT_TOKEN_PROGRAM"],
    [{ poolLpMint: mint, lpMint: mint, supply: 100, accounts: [{ ...account, amount: 80n }, { ...account, amount: 40n }] }, "LP_ACCOUNTS_EXCEED_SUPPLY"],
  ];
  for (const [input, reason] of cases) {
    const result = lpShareFromAccounts(input);
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, reason);
  }
});

test("a reconciled LP fraction is still labelled hypothetical", () => {
  const mint = "ABuX9ddQpXps92PyMxeuWimTeeCyL4WD176P9AZhpxm2";
  const result = lpShareFromAccounts({
    poolLpMint: mint,
    lpMint: mint,
    supply: 1000n,
    accounts: [{ mint, owner: TOKEN_PROGRAM, amount: 250n }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.hypothetical, true);
  assert.equal(result.sharePerMillion, 250000n);
  assert.match(result.note, /not control or redeemability/i);
});

test("the saved snapshot currently cannot support an LP fraction at all", () => {
  assert.equal(scenario.lpPath.status, "refused");
  assert.match(scenario.lpPath.reason, /No LP mint supply or LP token accounts/);
  assert.deepEqual(scenario.lpPath.requiredLiveReads, ["getTokenSupply(lpMint)", "getTokenLargestAccounts(lpMint)"]);
});

test("a user-selected share is validated and moves the answer the right way", () => {
  assert.equal(userShare(3000).ok, true);
  for (const bad of [0, 10_000, -1, 1.5, "abc", NaN]) assert.equal(userShare(bad).ok, false);
  const { feeHundredthsBps, reserves } = reservesFromSnapshot();
  const input = BigInt(scenario.inputRaw);
  const none = stressScenario({ reserves, amountIn: input, feeHundredthsBps, share: { num: 0n, den: 1n } });
  const light = stressScenario({ reserves, amountIn: input, feeHundredthsBps, share: userShare(3000).share });
  const heavy = stressScenario({ reserves, amountIn: input, feeHundredthsBps, share: userShare(6000).share });
  assert.equal(none.after.out, none.before.out);
  assert.ok(light.after.out < none.after.out);
  assert.ok(heavy.after.out < light.after.out);
});

test("the module does not touch the shared live-check code", () => {
  const source = readFileSync(new URL("../src/stress/withdrawal.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /from "\.\.?\/(live|api)\//);
  assert.doesNotMatch(source, /\bfetch\(/);
});

test("applyShare floors and refuses impossible fractions", () => {
  assert.equal(applyShare(1000n, { num: 1n, den: 3n }), 666n);
  assert.equal(applyShare(1000n, { num: 1n, den: 1n }), 0n);
  assert.throws(() => applyShare(1000n, { num: 2n, den: 1n }));
});
