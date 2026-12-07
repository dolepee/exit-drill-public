import test from "node:test";
import assert from "node:assert/strict";
import { positionLimit } from "../src/live/position-limit.mjs";
import { notionalToTokenRaw } from "../src/sizing.mjs";
import { swapOutHundredths } from "../src/cpmm.mjs";
import { parseDecimal } from "../src/decimal.mjs";

function exact(input, cents) {
  const out = swapOutHundredths({
    reserveIn:input.reserveToken,reserveOut:input.reserveQuote,
    amountIn:notionalToTokenRaw(cents*10_000n,input.tokenPrice,input.tokenDecimals),
    feeHundredthsBps:input.feeHundredthsBps,
  });
  const q = parseDecimal(input.quotePrice);
  return out*q.num*1_000_000n/(q.den*10n**BigInt(input.quoteDecimals));
}

test("the exact solver matches exhaustive cent checks, including nontrivial rounding", () => {
  for (const tokenDecimals of [0,2,6,9]) {
    for (const quoteDecimals of [2,6]) {
      for (const lossBps of [100n,500n,3500n]) {
        const input={
          tokenDecimals,quoteDecimals, lossBps, feeHundredthsBps:2550n,
          tokenPrice:"0.21",quotePrice:"0.9978",limitCents:2000n,
          reserveToken:650n*10n**BigInt(tokenDecimals),
          reserveQuote:137n*10n**BigInt(quoteDecimals),
        };
        let expected;
        for(let c=100n;c<=input.limitCents;c++) if(exact(input,c)>=c*(10_000n-lossBps))expected=c;
        const actual=positionLimit(input);
        assert.equal(actual.cents,expected);
        assert.equal(actual.status,expected===undefined?"NO_SIZE_IN_RANGE":expected===input.limitCents?"CHECK_LIMIT_REACHED":"MODELED");
      }
    }
  }
});

test("a bounded search will not guess and the app cap is explicit", () => {
  const opts={tokenDecimals:6,quoteDecimals:6,lossBps:500n,feeHundredthsBps:2500n,
    tokenPrice:"1",quotePrice:"1",reserveToken:100_000_000_000n,reserveQuote:100_000_000_000n,limitCents:1000n};
  assert.equal(positionLimit({...opts,scanBudget:0}).status,"UNAVAILABLE");
  assert.equal(positionLimit(opts).status,"CHECK_LIMIT_REACHED");
  assert.equal(positionLimit({...opts,quotePrice:"0.1"}).status,"NO_SIZE_IN_RANGE");
});
