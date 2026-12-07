import { parseDecimal } from "../decimal.mjs";
import { swapOutHundredths } from "../cpmm.mjs";

const CENT = 10_000n; // USD micro-units
const FEE_SCALE = 1_000_000n;
export const MAX_CHECK_CENTS = 50_000_000n;

/**
 * A proven maximum at one-cent precision on one CPMM route, or no result.
 * The continuous, unrounded curve is an upper bound on the actual integer output.
 * Every cent above the bound fails. Descending exact checks avoid assuming that
 * token/fee/output quantization leaves a monotone pass predicate.
 */
export function positionLimit({
  reserveToken, reserveQuote, tokenPrice, quotePrice, tokenDecimals,
  quoteDecimals, feeHundredthsBps, lossBps,
  limitCents = MAX_CHECK_CENTS, scanBudget = 2048,
}) {
  const minCents = 100n;
  if (reserveToken <= 0n || reserveQuote <= 0n || feeHundredthsBps < 0n ||
      feeHundredthsBps >= FEE_SCALE || lossBps < 0n || lossBps >= 10_000n ||
      limitCents < minCents ||
      ![tokenDecimals, quoteDecimals].every(d => Number.isInteger(d) && d >= 0 && d <= 18) ||
      ![tokenPrice, quotePrice].every(p => typeof p === "string" && p.length <= 128 && /^\d+(?:\.\d+)?$/.test(p))) {
    return { status: "UNAVAILABLE" };
  }
  const token = parseDecimal(tokenPrice);
  const quote = parseDecimal(quotePrice);
  if (token.num <= 0n || quote.num <= 0n) return { status: "UNAVAILABLE" };
  const tokensNum = CENT * 10n ** BigInt(tokenDecimals) * token.den;
  const tokensDen = token.num * 1_000_000n;
  const inputNum = tokensNum * (FEE_SCALE - feeHundredthsBps);
  const inputDen = tokensDen * FEE_SCALE;
  const usdNum = quote.num * 1_000_000n;
  const usdDen = quote.den * 10n ** BigInt(quoteDecimals);
  // A cent times (10000 - lossBps) is the exact required payout in micro-USD.
  const keep = 10_000n - lossBps;
  const numerator = reserveQuote * inputNum * usdNum - keep * usdDen * reserveToken * inputDen;
  const denominator = keep * usdDen * inputNum;
  if (numerator < minCents * denominator) return { status: "NO_SIZE_IN_RANGE" };
  const upper = numerator / denominator;
  for (let cents = upper < limitCents ? upper : limitCents, checked = 0;
    cents >= minCents; cents--, checked++) {
    if (checked >= scanBudget) return { status: "UNAVAILABLE" };
    const amountIn = cents * tokensNum / tokensDen;
    const quoteOut = swapOutHundredths({
      reserveIn: reserveToken, reserveOut: reserveQuote, amountIn, feeHundredthsBps,
    });
    const usdOut = quoteOut * usdNum / usdDen;
    if (usdOut >= cents * keep) {
      return { status: cents === limitCents ? "CHECK_LIMIT_REACHED" : "MODELED", cents, usdOut };
    }
  }
  return { status: "NO_SIZE_IN_RANGE" };
}
