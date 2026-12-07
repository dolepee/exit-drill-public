// GeckoTerminal as a timestamped onchain fallback and as venue coverage.
// Not a market-price API: a pool-trade reference, labelled as such.

import { UpstreamError } from "./marks.mjs";

const GT = "https://api.geckoterminal.com/api/v2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(fetchImpl, url, label) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetchImpl(url, { headers: { accept: "application/json" } });
    if (res.ok) return res.json();
    last = res;
    if (res.status === 429 || res.status >= 500) {
      const remaining = typeof fetchImpl.budgetRemaining === "function" ? fetchImpl.budgetRemaining() : Infinity;
      if (remaining < 2500) break;
      const after = Number(res.headers?.get?.("retry-after"));
      const waitMs = Math.min(Number.isFinite(after) && after > 0 ? after * 1000 : 800, 1500, remaining - 1500);
      await sleep(Math.max(0, waitMs));
      continue;
    }
    break;
  }
  throw new UpstreamError("geckoterminal", last?.status === 429 ? "rate limited (429)" : `${label} unavailable`, "geckoterminal");
}

/** Pools listing for a mint, all venues. Used for coverage, never for reserves. */
export async function poolsForMint({ mint, fetchImpl = fetch }) {
  const body = await getJson(fetchImpl, `${GT}/networks/solana/tokens/${mint}/pools?page=1`, "pools");
  return (body?.data ?? []).map((p) => ({
    pool: p.id.replace(/^solana_/, ""),
    name: p.attributes?.name ?? null,
    dex: p.relationships?.dex?.data?.id ?? null,
    reserveUsd: Number(p.attributes?.reserve_in_usd ?? 0),
  }));
}

/**
 * Pool-trade reference from a single non-anomalous swap: price, exact mint,
 * timestamp and signature all come from the same record.
 */
export async function poolTradeMark({ mint, pool, fetchImpl = fetch }) {
  const trades = await getJson(fetchImpl, `${GT}/networks/solana/pools/${pool}/trades?trade_volume_in_usd_greater_than=0`, "trades");
  const rows = trades?.data ?? [];
  for (const row of rows) {
    const t = row?.attributes ?? {};
    if (t.is_anomalous) continue;
    const isFrom = t.from_token_address === mint;
    const isTo = t.to_token_address === mint;
    if (!isFrom && !isTo) continue;
    const price = isFrom ? t.price_from_in_usd : t.price_to_in_usd;
    if (!price || !t.block_timestamp) continue;
    return {
      source: "geckoterminal-pool-trade",
      endpoint: "pool_trade",
      id: pool,
      symbol: null,
      price: String(price),
      at: t.block_timestamp,
      tradeHash: t.tx_hash ?? null,
      blockNumber: t.block_number ?? null,
      mint,
      note: "pool-trade reference from one settled swap, not a market-wide mark",
    };
  }
  throw new UpstreamError("geckoterminal", "no fresh non-anomalous trade for this exact mint", "geckoterminal");
}
