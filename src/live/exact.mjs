// Same-slot reserve verification.
//
// The first read only locates the addresses a pool points at (its two vaults and
// fee config). The final read then asks for the pool together with those three
// accounts in ONE getMultipleAccounts call, so the pool state, both vault balances
// and the fee config all come from a single context.slot. Nothing is stitched
// across reads: the second read is authoritative, the first is only a pointer.
//
// Every pointer is re-decoded and revalidated against that final batch, and the
// requested mint must be exactly the non-quote side on chain. Pools with a
// creator-fee mode we do not model are refused rather than priced.

import { decodePool, decodeVault, decodeConfig } from "./pools.mjs";
import { CPMM_PROGRAM, TOKEN_PROGRAM } from "./rpc.mjs";

const MAX_KEYS = 10; // PublicNode rejects 11 keys; 10 answers in ~35 ms

async function readMany(rpc, keys) {
  const out = new Map();
  let slot = null;
  for (let i = 0; i < keys.length; i += MAX_KEYS) {
    const chunk = keys.slice(i, i + MAX_KEYS);
    const { result } = await rpc.call("getMultipleAccounts", [chunk, { encoding: "base64" }]);
    const chunkSlot = result?.context?.slot ?? null;
    if (slot === null) slot = chunkSlot;
    else if (chunkSlot !== null && chunkSlot !== slot) throw new Error("snapshot moved between batches");
    (result?.value ?? []).forEach((value, index) => out.set(chunk[index], value));
  }
  return { values: out, slot };
}

const samePointers = (a, b) =>
  a.token0Vault === b.token0Vault &&
  a.token1Vault === b.token1Vault &&
  a.ammConfig === b.ammConfig &&
  a.token0Mint === b.token0Mint &&
  a.token1Mint === b.token1Mint;

/**
 * Verify one pool's reserves for `mint`.
 *
 * The returned slot is the final batch's slot, never a comparison of two reads.
 */
export async function verifyPoolSameSlot(rpc, address, { mint, quoteMints }) {
  // Probe: locate the accounts this pool points at. Its slot is not used.
  const probeRead = await readMany(rpc, [address]);
  const probeAccount = probeRead.values.get(address);
  if (!probeAccount?.data?.[0]) throw new Error(`pool ${address}: account missing`);
  if (probeAccount.owner !== CPMM_PROGRAM) throw new Error(`pool ${address}: not a CPMM pool`);
  const probe = decodePool(address, probeAccount.data[0]);

  // Final batch: pool, vault0, vault1 and config must share one context.slot. Ten
  // keys are allowed per call, so a pool's four accounts are never split.
  const keys = [address, probe.token0Vault, probe.token1Vault, probe.ammConfig];
  if (new Set(keys).size !== 4) throw new Error(`pool ${address}: duplicate account in the final batch`);
  const finalRead = await readMany(rpc, keys);
  const poolAccount = finalRead.values.get(address);
  if (!poolAccount?.data?.[0]) throw new Error(`pool ${address}: account missing from the final batch`);
  if (poolAccount.owner !== CPMM_PROGRAM) throw new Error(`pool ${address}: final account is not a CPMM pool`);
  const state = decodePool(address, poolAccount.data[0]);

  // The final read is only evidence if it names a real snapshot. A missing or
  // non-integer context.slot means the provider did not confirm a point in time.
  const finalSlot = finalRead.slot;
  if (!Number.isSafeInteger(finalSlot) || finalSlot <= 0) {
    throw new Error(`pool ${address}: final batch returned no positive slot`);
  }

  // The final decode is authoritative; the batch we read is only valid if the
  // pool still points at exactly those accounts.
  if (!samePointers(state, probe)) throw new Error(`pool ${address}: pool pointers moved between reads`);
  if (state.token0Vault === state.token1Vault) throw new Error(`pool ${address}: both sides share one vault`);

  const vault0 = decodeVault(state.token0Vault, finalRead.values.get(state.token0Vault));
  const vault1 = decodeVault(state.token1Vault, finalRead.values.get(state.token1Vault));
  for (const [i, vault] of [vault0, vault1].entries()) {
    if (vault.owner !== TOKEN_PROGRAM) throw new Error(`pool ${address}: vault ${i} is not an SPL token account`);
  }
  if (vault0.mint !== state.token0Mint || vault1.mint !== state.token1Mint) {
    throw new Error(`pool ${address}: vault mint does not match the pool's final state`);
  }

  const config = decodeConfig(finalRead.values.get(state.ammConfig), `pool ${address}: fee config`);

  // The requested mint must be exactly the non-quote side, read from chain.
  const quoteIndex = quoteMints.includes(state.token1Mint) ? 1 : quoteMints.includes(state.token0Mint) ? 0 : null;
  if (quoteIndex === null) throw new Error(`pool ${address}: no verified quote token`);
  const tokenIndex = quoteIndex === 1 ? 0 : 1;
  const tokenMint = tokenIndex === 0 ? state.token0Mint : state.token1Mint;
  if (tokenMint !== mint) throw new Error(`pool ${address}: non-quote side is not the requested mint`);

  // A creator fee adds to the swap fee. This model prices only the config's trade
  // fee, so an enabled creator fee is refused unless the config proves it is zero.
  // Mode 0 is the bidirectional case — the one most pools would use — not an
  // exemption: it is refused on the same terms as a one-sided mode.
  if (state.enableCreatorFee) {
    const where = state.creatorFeeOn === 0 ? "mode 0, both sides" : `mode ${state.creatorFeeOn}`;
    const rate = config.creatorFeeBps;
    if (rate === null) {
      throw new Error(`pool ${address}: unsupported creator-fee mode (${where}) with no verifiable rate`);
    }
    if (rate > 0) {
      throw new Error(`pool ${address}: unsupported creator-fee mode (${where}) at ${rate} bps`);
    }
  }

  const deduct = (side) => {
    const v = side === 0 ? vault0 : vault1;
    const accrued = state.fees.protocol[side] + state.fees.fund[side] + state.fees.creator[side];
    return v.amount > accrued ? v.amount - accrued : 0n;
  };

  const reserveToken = deduct(tokenIndex);
  const reserveQuote = deduct(quoteIndex);
  // Accrued fees must never be able to manufacture a deeper pool than exists.
  if (reserveToken === 0n || reserveQuote === 0n) {
    throw new Error(`pool ${address}: net reserves are zero after accrued fees`);
  }

  return {
    address,
    slot: finalSlot,
    state,
    config,
    quoteMint: quoteIndex === 1 ? state.token1Mint : state.token0Mint,
    tokenDecimals: tokenIndex === 0 ? state.token0Decimals : state.token1Decimals,
    quoteDecimals: quoteIndex === 0 ? state.token0Decimals : state.token1Decimals,
    reserveToken,
    reserveQuote,
    error: state.enabled ? null : "pool disabled or withdraw-only",
  };
}

/** Verify several pools, each at one slot, without mixing their snapshots. */
export async function verifyPools(rpc, addresses, { mint, quoteMints }) {
  const out = [];
  for (const address of addresses) {
    try {
      out.push(await verifyPoolSameSlot(rpc, address, { mint, quoteMints }));
    } catch (error) {
      out.push({ address, error: String(error.message).slice(0, 200) });
    }
  }
  return out;
}
