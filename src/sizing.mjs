// Position sizing: convert a USD notional to a token amount at a reference mark,
// price the exit against pool reserves, and solve for the largest notional that
// still exits inside the loss limit.

import { parseDecimal, toUnits } from "./decimal.mjs";
import { swapOut } from "./cpmm.mjs";

export const TOKEN_DECIMALS = 9n;
export const USD_DECIMALS = 6n;

/**
 * Token raw amount for a USD notional at a reference price.
 * mark is a decimal string or fraction; the result floors to the token's base unit.
 */
export function notionalToTokenRaw(notionalRawUsd, mark, tokenDecimals = Number(TOKEN_DECIMALS)) {
  const price = typeof mark === "string" ? parseDecimal(mark) : mark;
  if (price.num <= 0n) throw new Error("mark must be positive");
  // usd_raw is 1e6 units; token_raw uses the token's own decimals.
  const scaled = notionalRawUsd * 10n ** BigInt(tokenDecimals) * price.den;
  return scaled / (price.num * 10n ** USD_DECIMALS);
}

/** Proceeds in USDC raw units for selling `tokenRaw` into the pool. */
export function proceedsRaw({ tokenRaw, reserveToken, reserveUsd, feeBps }) {
  return swapOut({
    reserveIn: reserveToken,
    reserveOut: reserveUsd,
    amountIn: tokenRaw,
    feeBps,
  });
}

/**
 * Largest notional (USDC raw) whose exit still returns at least
 * (1 - limitBps/10000) of the notional. Monotone in notional, so bisection is exact.
 */
export function maxNotionalRaw({ mark, reserveToken, reserveUsd, feeBps, limitBps, tokenDecimals = Number(TOKEN_DECIMALS), ceilingRawUsd = 10_000_000_000_000n }) {
  const keep = 10_000n - BigInt(limitBps);
  const ok = (notional) => {
    if (notional === 0n) return true;
    const tokenRaw = notionalToTokenRaw(notional, mark, tokenDecimals);
    if (tokenRaw === 0n) return false;
    const out = proceedsRaw({ tokenRaw, reserveToken, reserveUsd, feeBps });
    return out * 10_000n >= notional * keep;
  };
  let lo = 0n;
  let hi = ceilingRawUsd;
  if (ok(hi)) return hi;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

/** Minimum whole micro-dollars that satisfy the requested loss limit. */
export function minProceedsRaw(notionalRawUsd, limitBps) {
  return (notionalRawUsd * (10_000n - BigInt(limitBps)) + 9_999n) / 10_000n;
}

/** A position check at a stated size, with everything needed to explain it. */
export function positionCheck({ notionalRawUsd, mark, reserveToken, reserveUsd, feeBps, limitBps, tokenDecimals = Number(TOKEN_DECIMALS) }) {
  const tokenRaw = notionalToTokenRaw(notionalRawUsd, mark, tokenDecimals);
  const proceeds = proceedsRaw({ tokenRaw, reserveToken, reserveUsd, feeBps });
  const floor = minProceedsRaw(notionalRawUsd, limitBps);
  const lossBps = notionalRawUsd === 0n ? 0 : Number(((notionalRawUsd - proceeds) * 10_000n) / notionalRawUsd);
  return {
    notionalRawUsd,
    tokenRaw,
    proceeds,
    floor,
    passes: proceeds >= floor,
    lossBps,
  };
}
