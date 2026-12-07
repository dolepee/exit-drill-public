// Convert quote-token base units to USD with an exact pinned mark.
// The displayed floor is USD; quote-token units are not dollars.

import { parseDecimal, formatUnitsRounded } from "./decimal.mjs";

/** @param {bigint} raw quote-token base units (6 dp) @param {string|{num:bigint,den:bigint}} mark USDC/USD */
export function quoteToUsdRaw(raw, mark) {
  const price = typeof mark === "string" ? parseDecimal(mark) : mark;
  if (price.num <= 0n) throw new Error("mark must be positive");
  return (raw * price.num) / price.den;
}

/** Display USD micro-dollars at 2 dp, rounding half up so 6591.837 shows 6591.84. */
export function usdText(raw) {
  return formatUnitsRounded(raw, 6, 2);
}

/** Parse a USD string like "6650.00" into 6-dp micro-dollars. */
export function parseUsd(text) {
  const value = parseDecimal(text);
  return (value.num * 1_000_000n) / value.den;
}
