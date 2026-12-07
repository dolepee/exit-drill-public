// Pool discovery, provider-injected and ordered narrowest-first.
//
// CoinGecko onchain first when a deployment key exists, then Raydium's own v3 API
// (authoritative programId and count, keyless), then GeckoTerminal for coverage.
// None of these read reserves; exact accounts are verified at one slot afterwards.
//
// A single page is not the whole market: a full page from CoinGecko or
// GeckoTerminal is marked potentially partial, and that makes coverage incomplete
// rather than letting a short candidate list read as a market-wide result.

import { coinGeckoConfig, coinGeckoHeaders } from "./marks.mjs";
import { scrub } from "./scrub.mjs";

const RAYDIUM = "https://api-v3.raydium.io/pools/info/mint";
const GT = "https://api.geckoterminal.com/api/v2";
const PAGE_SIZE = 20;
// A missing, invalid or zero listing value does not establish zero liquidity.
function reportedDepth(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const depth = Number(value);
  return Number.isFinite(depth) && depth > 0 ? depth : null;
}

export const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";

async function json(fetchImpl, url, label, headers = {}) {
  const res = await fetchImpl(url, { headers });
  if (!res.ok) throw new Error(`${label} ${res.status}`);
  return res.json();
}

// A provider exception is public output once it lands in `providers`. Keep only a
// scrubbed, short form: no URLs, no key material, no raw upstream body.
const reasonOf = (error) => scrub(error?.message ?? error).slice(0, 120);

/** CoinGecko onchain pools for a mint, when the deployment supplies a key. */
export async function discoverCoinGecko({ mint, fetchImpl, coinGecko = coinGeckoConfig(), network = "solana" }) {
  if (!coinGecko.apiKey) throw new Error("coingecko discovery needs a server-side key");
  const body = await json(
    fetchImpl,
    `${coinGecko.base}/onchain/networks/${network}/tokens/${mint}/pools?page=1`,
    "coingecko pools",
    coinGeckoHeaders(coinGecko),
  );
  const rows = body?.data ?? [];
  return {
    truncated: rows.length >= PAGE_SIZE,
    pools: rows.map((row) => ({
      pool: String(row?.attributes?.address ?? "").trim(),
      programId: null,
      dex: row?.relationships?.dex?.data?.id ?? null,
      reserveUsd: reportedDepth(row?.attributes?.reserve_in_usd),
      source: "coingecko",
    })).filter((p) => p.pool),
  };
}

/** Raydium v3: authoritative programId per pool, plus count for truncation. */
export async function discoverRaydium({ mint, fetchImpl }) {
  const url = `${RAYDIUM}?mint1=${mint}&poolType=all&poolSortField=default&sortType=desc&pageSize=100&page=1`;
  const body = await json(fetchImpl, url, "raydium pools");
  const rows = body?.data?.data ?? [];
  return {
    truncated: Number(body?.data?.count ?? rows.length) > rows.length,
    pools: rows.map((row) => ({
      pool: String(row.id),
      programId: row.programId ?? null,
      dex: row.programId === CPMM_PROGRAM ? "raydium-cpmm" : (row.programId ?? "unknown"),
      reserveUsd: reportedDepth(row.tvl),
      source: "raydium",
      mints: [row.mintA?.address, row.mintB?.address].filter(Boolean),
    })),
  };
}

/** GeckoTerminal listing, used for coverage of venues we do not model. */
export async function discoverGeckoTerminal({ mint, fetchImpl }) {
  const body = await json(fetchImpl, `${GT}/networks/solana/tokens/${mint}/pools?page=1`, "geckoterminal pools");
  const rows = body?.data ?? [];
  return {
    truncated: rows.length >= PAGE_SIZE,
    pools: rows.map((row) => ({
      pool: String(row.id).replace(/^solana_/, ""),
      dex: row.relationships?.dex?.data?.id ?? null,
      reserveUsd: reportedDepth(row.attributes?.reserve_in_usd),
      source: "geckoterminal",
    })),
  };
}

/**
 * Discovery in order, with the first provider that answers deciding candidates.
 * Every listing also contributes to venue coverage, and a full single page is
 * flagged as potentially partial.
 */
export async function discover({ mint, fetchImpl, coinGecko = coinGeckoConfig(), providers = {} }) {
  const attempted = [];
  let candidates = [];
  let candidateTruncated = false;
  let source = null;
  const listing = [];
  let broadListing = false;
  let partialListing = false;

  const chain = [
    ["coingecko", () => discoverCoinGecko({ mint, fetchImpl, coinGecko })],
    ["raydium", () => discoverRaydium({ mint, fetchImpl })],
  ];
  for (const [name, run] of chain) {
    if (providers[name] === false) continue;
    try {
      const out = await run();
      attempted.push({ provider: name, ok: true, partial: Boolean(out.truncated) });
      listing.push(...out.pools);
      partialListing ||= Boolean(out.truncated);
      if (name === "coingecko" && out.pools.length > 0) broadListing = true;
      if (name === "coingecko") {
        // A dex label of raydium* is a hint only; the on-chain owner decides CPMM.
        candidates = out.pools.filter((p) => !p.dex || (/raydium/i.test(p.dex) && !/clmm|concentrated/i.test(p.dex)));
      } else {
        candidates = out.pools.filter((p) => p.programId === CPMM_PROGRAM);
      }
      candidateTruncated = out.truncated;
      source = name;
      if (candidates.length > 0) break;
    } catch (error) {
      attempted.push({ provider: name, ok: false, reason: reasonOf(error) });
    }
  }

  let coverage = [];
  let coverageOk = false;
  let coveragePartial = false;
  const coverageSources = [];
  if (providers.geckoterminal !== false) {
    try {
      const out = await discoverGeckoTerminal({ mint, fetchImpl });
      coverage = out.pools;
      coverageOk = true;
      coveragePartial = out.truncated;
      coverageSources.push("geckoterminal");
      attempted.push({ provider: "geckoterminal", ok: true, partial: out.truncated });
    } catch (error) {
      attempted.push({ provider: "geckoterminal", ok: false, reason: reasonOf(error) });
    }
  }
  // The candidate listing is venue evidence for the venue that produced it. Raydium's
  // own index only speaks for Raydium, so it can add pools but must never on its own
  // declare cross-venue coverage complete.
  if (listing.length > 0) {
    const seen = new Map(coverage.map((c, index) => [c.pool, index]));
    for (const row of listing) {
      const index = seen.get(row.pool);
      if (index === undefined) {
        seen.set(row.pool, coverage.length);
        coverage.push(row);
      } else if (coverage[index].reserveUsd === null && row.reserveUsd !== null) {
        coverage[index] = { ...coverage[index], reserveUsd: row.reserveUsd };
      }
    }
    if (broadListing) { coverageOk = true; coverageSources.push("coingecko"); }
  }
  if (partialListing) coveragePartial = true;

  return {
    candidates,
    truncated: candidateTruncated,
    partial: candidateTruncated || coveragePartial,
    source,
    coverage,
    coverageOk,
    coverageSources,
    attempted,
  };
}
