// One-pool withdrawal stress, offline.
//
// Two ways in, one shape out:
//   1. a measured share taken from a confirmed withdrawal on the same pool;
//   2. a share the user selects, applied to freshly verified reserves.
//
// A largest-LP-holder share is deliberately NOT accepted from a token balance alone.
// An LP token account proves a balance at one slot, not control, not redeemability,
// and not that the holder would exit. `lpShareFromAccounts` therefore only returns a
// share when mint identity, account ownership, supply and sums all reconcile, and it
// always marks the result hypothetical. Anything missing is a refusal with a reason.

const TOKEN_PROGRAMS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]);

/** Amount from an SPL token account (offset 64), or null if the bytes are too short. */
export function vaultAmount(base64) {
  const data = Buffer.from(String(base64), "base64");
  if (data.length < 72) return null;
  return data.readBigUInt64LE(64);
}

/** Pending fees per side, from the pool state. */
export function poolFees(base64) {
  const data = Buffer.from(String(base64), "base64");
  if (data.length < 405) return null;
  const perSide = (j) => [341, 357, 397].reduce((sum, offset) => sum + data.readBigUInt64LE(offset + 8 * j), 0n);
  return { pending0: perSide(0), pending1: perSide(1) };
}

/** Trade fee, in hundredths of a basis point, from the pool's amm config account. */
export function configFee(configBase64) {
  const data = Buffer.from(String(configBase64), "base64");
  if (data.length < 20) return null;
  return data.readBigUInt64LE(12);
}

/** Net reserves: vault balance minus fees the pool has accrued but not yet moved. */
export function netReserves({ poolStateBase64, vaultBase64s, configBase64 }) {
  const fees = poolFees(poolStateBase64);
  if (!fees) throw new Error("pool state too short to decode");
  const feeHundredthsBps = configFee(configBase64);
  if (feeHundredthsBps === null) throw new Error("config account too short to decode");
  const balances = vaultBase64s.map(vaultAmount);
  if (balances.some((b) => b === null)) throw new Error("vault account too short to decode");
  return {
    feeHundredthsBps,
    reserves: [balances[0] - fees.pending0, balances[1] - fees.pending1],
  };
}

/** Exact share removed, as a reduced fraction, plus whether both sides moved together. */
export function measuredShare(before, after, tolerance = 1n) {
  if (before <= 0n || after < 0n || after > before) return { ok: false, reason: "RESERVES_INCONSISTENT" };
  const removed = before - after;
  const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
  const divisor = gcd(removed, before);
  const share = { num: removed / divisor, den: before / divisor };
  // A proportional burn leaves the same ratio on both sides.
  const left = before === 0n ? 0n : (after * 1_000_000n) / before;
  return { ok: true, share, remainingPerMillion: left, tolerance };
}

/** Both vault sides must fall by the same share for this to be an LP withdrawal. */
export function shareIsProportional(sides, tolerancePerMillion = 100n) {
  const remaining = sides.map(([before, after]) => {
    if (before <= 0n || after < 0n || after > before) return null;
    return (after * 1_000_000n) / before;
  });
  if (remaining.some((r) => r === null)) return { ok: false, reason: "RESERVES_INCONSISTENT" };
  const spread = remaining[0] > remaining[1] ? remaining[0] - remaining[1] : remaining[1] - remaining[0];
  if (spread > tolerancePerMillion) return { ok: false, reason: "NOT_A_PROPORTIONAL_WITHDRAWAL", spread };
  return { ok: true, remainingPerMillion: remaining[0] };
}

/** Apply a share to one reserve, flooring. */
export function applyShare(amount, share) {
  if (!share || share.num < 0n || share.den <= 0n || share.num >= share.den) {
    if (share && share.num === share.den) return 0n;
    throw new Error("share must be a fraction in [0, 1)");
  }
  return (amount * (share.den - share.num)) / share.den;
}

/**
 * Largest-LP share, only if every identity and supply check reconciles.
 * Returns hypothetical: true even then — a balance is not an intent to exit.
 */
export function lpShareFromAccounts({ poolLpMint, lpMint, supply, accounts }) {
  if (!lpMint || !poolLpMint) return { ok: false, reason: "LP_MINT_MISSING" };
  if (lpMint !== poolLpMint) return { ok: false, reason: "LP_MINT_MISMATCH" };
  if (!Number.isSafeInteger(supply) && typeof supply !== "bigint") return { ok: false, reason: "LP_SUPPLY_MISSING" };
  const total = BigInt(supply);
  if (total <= 0n) return { ok: false, reason: "LP_SUPPLY_EMPTY" };
  if (!Array.isArray(accounts) || accounts.length === 0) return { ok: false, reason: "LP_ACCOUNTS_MISSING" };
  let sum = 0n;
  let largest = 0n;
  for (const account of accounts) {
    if (account?.mint !== lpMint) return { ok: false, reason: "LP_ACCOUNT_MINT_MISMATCH" };
    if (!TOKEN_PROGRAMS.has(account?.owner)) return { ok: false, reason: "LP_ACCOUNT_NOT_TOKEN_PROGRAM" };
    const amount = typeof account.amount === "bigint" ? account.amount : BigInt(account?.amount ?? -1);
    if (amount < 0n) return { ok: false, reason: "LP_ACCOUNT_AMOUNT_INVALID" };
    sum += amount;
    if (amount > largest) largest = amount;
    if (sum > total) return { ok: false, reason: "LP_ACCOUNTS_EXCEED_SUPPLY" };
  }
  const removed = (largest * 1_000_000n) / total;
  return {
    ok: true,
    hypothetical: true,
    share: { num: largest, den: total },
    sharePerMillion: removed,
    note: "A balance at one slot is not control or redeemability; this is a hypothetical exit, not a forecast.",
  };
}

/** A user-selected stress, in basis points removed, validated. */
export function userShare(bps) {
  const value = Number(bps);
  if (!Number.isInteger(value) || value < 1 || value > 9_900) return { ok: false, reason: "SHARE_OUT_OF_RANGE" };
  return { ok: true, share: { num: BigInt(value), den: 10_000n }, hypothetical: true };
}

/** Price one exit against baseline and stressed reserves with the same fee and size. */
export function stressScenario({ reserves, amountIn, feeHundredthsBps, share }) {
  const [reserveIn, reserveOut] = reserves.map(BigInt);
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error("reserves must be positive");
  const input = BigInt(amountIn);
  const net = input - (input * BigInt(feeHundredthsBps) + 999_999n) / 1_000_000n;
  if (net <= 0n) throw new Error("fee leaves no tradeable input");
  const out = (reserveOut * net) / (reserveIn + net);
  const stressedIn = applyShare(reserveIn, share);
  const stressedOut = applyShare(reserveOut, share);
  const after = (stressedOut * net) / (stressedIn + net);
  return {
    before: { reserveIn, reserveOut, out },
    after: { reserveIn: stressedIn, reserveOut: stressedOut, out: after },
    delta: out - after,
  };
}
