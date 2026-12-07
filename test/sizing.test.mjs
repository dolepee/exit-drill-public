import test from "node:test";
import assert from "node:assert/strict";
import { notionalToTokenRaw, positionCheck, maxNotionalRaw, minProceedsRaw } from "../src/sizing.mjs";

const MARK = "4.146996408923022";
const BEFORE = { reserveToken: 160959383766663n, reserveUsd: 661057243105n };
const AFTER = { reserveToken: 76193547112790n, reserveUsd: 312925284395n };
const LIMIT = 500; // 5% loss
const FEE = 25n;

test("notional converts to the token at the reference mark", () => {
  // $20,000 at 4.146996408923022 is 4822.767619708 wNEAR (9 dp)
  assert.equal(notionalToTokenRaw(20_000_000_000n, MARK), 4822767619708n);
  assert.equal(notionalToTokenRaw(10_000_000_000n, MARK), 2411383809854n);
});

test("the $20,000 exit fails after the withdrawal and the $10,000 exit survives", () => {
  const big = positionCheck({ notionalRawUsd: 20_000_000_000n, mark: MARK, ...AFTER, feeBps: FEE, limitBps: LIMIT });
  const small = positionCheck({ notionalRawUsd: 10_000_000_000n, mark: MARK, ...AFTER, feeBps: FEE, limitBps: LIMIT });
  assert.equal(big.passes, false);
  assert.equal(small.passes, true);
});

test("the $20,000 exit clears the limit before the withdrawal", () => {
  const big = positionCheck({ notionalRawUsd: 20_000_000_000n, mark: MARK, ...BEFORE, feeBps: FEE, limitBps: LIMIT });
  assert.equal(big.passes, true);
});

test("the boundary is exact: the maximum passes and one unit more fails", () => {
  for (const reserves of [BEFORE, AFTER]) {
    const max = maxNotionalRaw({ mark: MARK, ...reserves, feeBps: FEE, limitBps: LIMIT });
    assert.ok(max > 0n, "boundary must be positive");
    const atMax = positionCheck({ notionalRawUsd: max, mark: MARK, ...reserves, feeBps: FEE, limitBps: LIMIT });
    const over = positionCheck({ notionalRawUsd: max + 1_000_000n, mark: MARK, ...reserves, feeBps: FEE, limitBps: LIMIT });
    assert.equal(atMax.passes, true);
    assert.equal(over.passes, false);
  }
});

test("the withdrawal halves the largest safe position", () => {
  const before = maxNotionalRaw({ mark: MARK, ...BEFORE, feeBps: FEE, limitBps: LIMIT });
  const after = maxNotionalRaw({ mark: MARK, ...AFTER, feeBps: FEE, limitBps: LIMIT });
  assert.ok(after < before / 2n, "post-withdrawal boundary must be less than half the pre-withdrawal one");
});

test("a higher fee can only shrink the boundary", () => {
  const at25 = maxNotionalRaw({ mark: MARK, ...AFTER, feeBps: 25n, limitBps: LIMIT });
  const at50 = maxNotionalRaw({ mark: MARK, ...AFTER, feeBps: 50n, limitBps: LIMIT });
  assert.ok(at50 < at25);
});

test("the loss floor rounds up to a whole micro-dollar", () => {
  assert.equal(minProceedsRaw(101n, 500n), 96n);
  assert.equal(positionCheck({notionalRawUsd:101n,mark:MARK,...AFTER,feeBps:FEE,limitBps:LIMIT}).floor, 96n);
});

test("six and eight decimal reserves use their own token precision", () => {
  const opts={mark:"1",reserveUsd:100_000_000_000n,feeBps:FEE,limitBps:LIMIT};
  const caps=[6,8,9].map(tokenDecimals=>maxNotionalRaw({...opts,tokenDecimals,reserveToken:100_000n*10n**BigInt(tokenDecimals)}));
  assert.ok(caps.every(x=>x>4_000_000_000n&&x<6_000_000_000n));
  assert.ok(caps.reduce((a,b)=>a>b?a:b)-caps.reduce((a,b)=>a<b?a:b)<10n);
});
