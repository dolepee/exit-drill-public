import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { positionCheck } from "../src/sizing.mjs";
import { formatUnitsRounded } from "../src/decimal.mjs";

const read = (p) => JSON.parse(readFileSync(new URL(`../fixtures/${p}`, import.meta.url), "utf8"));
const historical = read("historical-replay.json");
const rescue = read("same-slot-rescue-accounts.json");

test("the 50 bps case is pinned in the fixture and reproduces from the model", () => {
  const fee = historical.feeSensitivity;
  assert.equal(fee.feeBps, 50);
  const keyOf = { primary: "primaryMark", poolSpot: "poolSpot" };
  for (const [markName, mark] of Object.entries(historical.marks)) {
    for (const side of ["before", "after"]) {
      const check = positionCheck({
        notionalRawUsd: 20_000_000_000n,
        mark: mark.price,
        reserveToken: BigInt(historical.reserves[side].tokenRaw),
        reserveUsd: BigInt(historical.reserves[side].quoteRaw),
        feeBps: 50n,
        limitBps: 500n,
      });
      assert.equal(fee[keyOf[markName]][`${side}Raw`], check.proceeds.toString(), `${markName} ${side} raw`);
      assert.equal(fee[keyOf[markName]][`${side}Usd`], formatUnitsRounded(check.proceeds, 6, 2));
    }
  }
  assert.equal(fee.primaryMark.afterUsd, "18540.30");
  assert.equal(fee.poolSpot.afterUsd, "18710.13");
});

test("the withdrawal moved both vaults by the same share", () => {
  const p = historical.withdrawalProportionality;
  assert.equal(p.tokenRatio, p.quoteRatio, "a proportional burn, not a swap");
  assert.equal(p.removedPercent, "0.5266");
  const t0=BigInt(historical.reserves.before.tokenRaw), t1=BigInt(historical.reserves.after.tokenRaw);
  const q0=BigInt(historical.reserves.before.quoteRaw), q1=BigInt(historical.reserves.after.quoteRaw);
  const delta=t1*q0-q1*t0;
  assert.ok((delta<0n?-delta:delta)*10_000n <= t0*q0, "vault removal ratios match within one basis point");
  assert.equal(((t0-t1)*10_000n+t0/2n)/t0,5266n);
  assert.equal(((q0-q1)*10_000n+q0/2n)/q0,5266n);
});

test("pinned decimals either name their evidence or say unavailable", () => {
  for (const key of ["referencePriceUsd", "quoteTokenUsd"]) {
    const entry = rescue.proof.provenance[key];
    assert.ok(entry, `${key} must carry a provenance record`);
    assert.ok(["evidenced", "unavailable"].includes(entry.status), `${key} status`);
    if (entry.status === "evidenced") {
      assert.ok(entry.endpoint && entry.field && entry.capturedAt, `${key} must name endpoint, field and time`);
    } else {
      assert.match(entry.detail, /no endpoint|not reconstruct/i);
    }
  }
});

test("the alternate is unaffected by a Raydium-only shock", () => {
  assert.equal(rescue.proof.shockScope, "raydium-only");
  assert.equal(rescue.proof.alternateUnaffected, true);
  assert.equal(rescue.proof.alternateBaselineRaw, rescue.proof.meteoraExpectedRaw);
  assert.equal(rescue.proof.meteoraMinimumRaw, "6914764561");
});

test("the two fixtures stay distinct", () => {
  assert.ok(historical.id && rescue.proof.meteoraPool);
  assert.notEqual(rescue.proof.meteoraPool, historical.pool);
  assert.equal(rescue.slot, 478226107);
  assert.notEqual(historical.pool, rescue.proof.meteoraPool);
  assert.ok(!("slot" in historical) || historical.slot !== rescue.slot);
});
