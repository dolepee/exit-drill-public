// Candidate handling between discovery and on-chain verification.
//
// Discovery can only label a venue, not classify it: CoinGecko rows carry no
// programId, so a generic "raydium" label may be a CPMM pool, an AMM v4 pool or
// something else. Verification is the only authority. When every verified
// candidate turns out to be a different program, one bounded Raydium listing is
// worth asking for, because that index carries the authoritative programId.

import { CPMM_PROGRAM } from "./discovery.mjs";

/** True only when nothing verified and the first source could not classify. */
export function shouldAskRaydium({ source, verifiedCount, alreadyAsked, providers = {} }) {
  if (providers.raydium === false) return false;
  if (alreadyAsked) return false;
  if (verifiedCount > 0) return false;
  return source === "coingecko";
}

/** Union by pool address; a row with a programId wins over one without. */
export function mergeCandidates(primary = [], secondary = []) {
  const byPool = new Map();
  for (const row of [...primary, ...secondary]) {
    if (!row?.pool) continue;
    const existing = byPool.get(row.pool);
    if (!existing || (!existing.programId && row.programId)) byPool.set(row.pool, row);
  }
  return [...byPool.values()];
}

/** Only Raydium rows that name the CPMM program, for the bounded fallback. */
export function cpmmOnly(pools = []) {
  return pools.filter((p) => p?.programId === CPMM_PROGRAM);
}

/**
 * Split verification failures by what they mean. A different owner is not a CPMM
 * pool at all; a decode, vault, mint or slot failure is a CPMM pool we could not
 * verify, and only that second kind makes a route miss ambiguous.
 */
export function classifyFailures(pools = []) {
  const wrongProgram = [];
  const unverified = [];
  for (const pool of pools) {
    if (!pool?.error) continue;
    if (/not a CPMM pool/i.test(pool.error)) wrongProgram.push(pool);
    else unverified.push(pool);
  }
  return { wrongProgram, unverified };
}

// Provider listings explain gaps but do not verify reserves or ownership.
export function unmodeledRaydiumCoverage(rows = []) {
  const labels = new Set();
  for (const row of rows) {
    if (row.programId === "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK") labels.add("Raydium CLMM");
    if (row.programId === "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8") labels.add("Raydium AMM v4");
  }
  return [...labels].sort().map((label) => `Raydium's index reports a ${label} pool for this token; Exit Drill did not model that pool`);
}
