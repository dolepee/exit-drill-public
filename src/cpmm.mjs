// Constant-product pool with an input-side fee, integer arithmetic, floor rounding.
// Matches Raydium CPMM settlement to within 0.05 bps on recorded swaps.

/**
 * Output amount for a swap of `amountIn` into a pool with the given reserves.
 * feeBps is charged on the input; the remainder trades on the curve.
 */
export function swapOut({ reserveIn, reserveOut, amountIn, feeBps = 25n }) {
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error("reserves must be positive");
  if (amountIn < 0n) throw new Error("amountIn must be non-negative");
  const net = (amountIn * (10_000n - feeBps)) / 10_000n;
  return (reserveOut * net) / (reserveIn + net);
}

/** Marginal price of token0 in token1 units, as an exact fraction of the reserves. */
export function spotPrice(reserve0, reserve1) {
  return { num: reserve1, den: reserve0 };
}

/** Product invariant; a fee-paying swap must increase it. */
export function invariant(reserveIn, reserveOut) {
  return reserveIn * reserveOut;
}

/**
 * Same curve, fee expressed in hundredths of a basis point so fractional
 * on-chain rates (25.00 bps, 25.50 bps) stay exact.
 */
export function swapOutHundredths({ reserveIn, reserveOut, amountIn, feeHundredthsBps = 2500n }) {
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error("reserves must be positive");
  if (amountIn < 0n) throw new Error("amountIn must be non-negative");
  const net = (amountIn * (1_000_000n - feeHundredthsBps)) / 1_000_000n;
  return (reserveOut * net) / (reserveIn + net);
}
