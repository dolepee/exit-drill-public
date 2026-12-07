// Recorded snapshots keep the site honest during a provider outage: a stored
// account set is replayed offline and labelled with the slot it was read at.
//
// This module is pure: it never touches the filesystem, so the same code runs in
// a Worker where node:fs does not exist. The CLI (or the site's staged replay
// metadata) supplies the snapshot.

import { decodePool } from "./pools.mjs";

/** Normalise a staged snapshot into { slot, accounts } rows. */
export function recordedPoolsFrom(snapshot) {
  if (!snapshot?.accounts) return [];
  return Object.entries(snapshot.accounts)
    .filter(([, account]) => account?.owner === "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C")
    .map(([address, account]) => ({ address, account, slot: snapshot.slot ?? null }));
}

/** A recorded pool state for this mint, if one was captured. */
export function recordedPoolFor(mint, rows = []) {
  for (const row of rows) {
    try {
      const state = decodePool(row.address, row.account.data[0]);
      if (state.token0Mint !== mint && state.token1Mint !== mint) continue;
      return { ...state, slot: row.slot ?? null, source: "recorded", recordedAt: row.slot ?? null };
    } catch {
      continue;
    }
  }
  return null;
}
