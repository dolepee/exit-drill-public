// Timestamped USD marks. CoinGecko is the reference; the API key, if any, is read
// from deployment configuration on the server only and never leaves it.
//
// Two CoinGecko plans exist and they are not interchangeable:
//   demo      api.coingecko.com      x-cg-demo-api-key   (keyless works, rate limited)
//   pro       pro-api.coingecko.com  x-cg-pro-api-key    (Analyst/Pro, key required)
// The plan is explicit so a Pro key is never sent to the demo host, or vice versa.

import { parseDecimal } from "../decimal.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const COINGECKO_PLANS = {
  demo: { base: "https://api.coingecko.com/api/v3", header: "x-cg-demo-api-key" },
  pro: { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key" },
};

/** Resolve a plan, its host and its header once, then pass it to every call. */
export function coinGeckoConfig({ plan = "demo", apiKey = null, base, header } = {}) {
  const chosen = COINGECKO_PLANS[plan];
  if (!chosen) throw new Error(`unknown CoinGecko plan: ${plan}`);
  return {
    plan,
    base: base ?? chosen.base,
    header: header ?? chosen.header,
    apiKey: apiKey ?? null,
  };
}

export function coinGeckoHeaders(config = coinGeckoConfig()) {
  return config.apiKey ? { [config.header]: config.apiKey } : {};
}

/** One retry on 429/5xx, honouring Retry-After and the request's remaining budget. */
async function getJson(fetchImpl, url, headers, label) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetchImpl(url, { headers });
    if (res.ok) return res;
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
  const status = last?.status ?? "unknown";
  const detail = status === 429 ? "rate limited (429)" : `${label} ${status}`;
  throw new UpstreamError("coingecko", detail, url);
}

/** Resolve a Solana mint to a CoinGecko asset and a USD mark with its timestamp. */
export async function tokenMark({ mint, fetchImpl = fetch, coinGecko = coinGeckoConfig() }) {
  const headers = coinGeckoHeaders(coinGecko);
  const contractUrl = `${coinGecko.base}/coins/solana/contract/${mint}?localization=false&tickers=false&community_data=false&developer_data=false`;
  const contract = await getJson(fetchImpl, contractUrl, headers, "contract lookup").catch((error) => {
    if (/404/.test(error.message)) return null;
    throw error;
  });
  if (contract?.ok) {
    const body = await contract.json();
    const price = body?.market_data?.current_price?.usd;
    if (typeof price === "number" && Number.isFinite(price) && price > 0) {
      return { source: "coingecko", endpoint: "contract", id: body.id, symbol: body.symbol, price: String(price), at: body.last_updated };
    }
  }
  const priceUrl = `${coinGecko.base}/simple/token_price/solana?contract_addresses=${mint}&vs_currencies=usd&include_last_updated_at=true`;
  const res = await getJson(fetchImpl, priceUrl, headers, "token price");
  const body = await res.json();
  const row = body?.[mint.toLowerCase()] ?? body?.[mint];
  if (!row?.usd) throw new UpstreamError("coingecko", "mint is not listed with a usd price", priceUrl);
  return {
    source: "coingecko",
    endpoint: "token_price",
    id: null,
    symbol: null,
    price: String(row.usd),
    at: row.last_updated_at ? new Date(row.last_updated_at * 1000).toISOString() : null,
  };
}

/** USD mark for a quote token (USDC by default). */
export async function quoteMark({ id = "usd-coin", fetchImpl = fetch, coinGecko = coinGeckoConfig() } = {}) {
  const headers = coinGeckoHeaders(coinGecko);
  const url = `${coinGecko.base}/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_last_updated_at=true`;
  const res = await getJson(fetchImpl, url, headers, "quote mark");
  const body = await res.json();
  const row = body?.[id];
  if (!row?.usd) throw new UpstreamError("coingecko", "no quote mark", url);
  return {
    source: "coingecko",
    endpoint: "simple_price",
    id,
    price: String(row.usd),
    at: row.last_updated_at ? new Date(row.last_updated_at * 1000).toISOString() : null,
  };
}

/**
 * Unlisted mints: CoinGecko's Pro onchain price for one contract address.
 *
 * This is a pool reference published by CoinGecko, not a market-wide mark, so it
 * is labelled separately. Every value comes from the official response:
 * `data.attributes.token_prices[mint]` and `data.attributes.last_trade_timestamp[mint]`.
 * The mint key must match exactly (Solana mints are case-sensitive); a price must be
 * a plain positive decimal kept as text, never a float; the timestamp must be real,
 * so nothing is stamped with the local clock. Anything missing, stale or odd is refused.
 */
export const ONCHAIN_SOURCE = "coingecko-onchain";
const PLAIN_POSITIVE_DECIMAL = /^\d+(?:\.\d+)?$/;
const SECONDS_TIMESTAMP = /^\d{10}$/;

export async function onchainTokenMark({ mint, fetchImpl = fetch, coinGecko = coinGeckoConfig(), network = "solana" }) {
  if (coinGecko.plan !== "pro") throw new UpstreamError(ONCHAIN_SOURCE, "onchain price needs the Pro plan", ONCHAIN_SOURCE);
  if (!coinGecko.apiKey) throw new UpstreamError(ONCHAIN_SOURCE, "onchain price needs a server-side key", ONCHAIN_SOURCE);
  const url = `${coinGecko.base}/onchain/simple/networks/${network}/token_price/${mint}`;
  const res = await getJson(fetchImpl, url, coinGeckoHeaders(coinGecko), "onchain token price");
  const body = await res.json();
  const attributes = body?.data?.attributes ?? {};
  const prices = attributes.token_prices ?? {};
  const stamps = attributes.last_trade_timestamp ?? {};

  if (!Object.hasOwn(prices, mint)) {
    throw new UpstreamError(ONCHAIN_SOURCE, "mint is not in the onchain price response", url);
  }
  const raw = prices[mint];
  if (typeof raw !== "string" || !PLAIN_POSITIVE_DECIMAL.test(raw.trim())) {
    throw new UpstreamError(ONCHAIN_SOURCE, "onchain price is not a plain decimal", url);
  }
  let exact;
  try {
    exact = parseDecimal(raw.trim());
  } catch {
    throw new UpstreamError(ONCHAIN_SOURCE, "onchain price is not a decimal", url);
  }
  if (exact.num <= 0n) throw new UpstreamError(ONCHAIN_SOURCE, "onchain price is not positive", url);

  const stamp = stamps?.[mint];
  if (typeof stamp !== "string" || !SECONDS_TIMESTAMP.test(stamp.trim())) {
    throw new UpstreamError(ONCHAIN_SOURCE, "onchain price has no usable trade timestamp", url);
  }
  const at = new Date(Number(stamp.trim()) * 1000);
  if (!Number.isFinite(at.getTime())) {
    throw new UpstreamError(ONCHAIN_SOURCE, "onchain trade timestamp is not a real time", url);
  }

  return {
    source: ONCHAIN_SOURCE,
    endpoint: "onchain_token_price",
    id: null,
    symbol: null,
    price: raw.trim(),
    at: at.toISOString(),
    mint,
    note: "onchain pool reference published by CoinGecko, not a market-wide mark",
  };
}

/** Fresh trade on one independently verified pool, never a market-wide mark. */
export async function proPoolTradeMark({ mint, quoteMint, pool, fetchImpl, coinGecko, now, maxAge, futureTolerance }) {
  if (coinGecko.plan !== "pro" || !coinGecko.apiKey || !pool || !quoteMint) {
    throw new UpstreamError("coingecko", "authenticated pool trade unavailable", null);
  }
  const url = `${coinGecko.base}/onchain/networks/solana/pools/${pool}/trades`;
  const res = await fetchImpl(url, { headers: coinGeckoHeaders(coinGecko) });
  if (!res.ok) throw new UpstreamError("coingecko", `pool trades ${res.status}`, url);
  const data = (await res.json())?.data;
  let newest;
  for (const row of Array.isArray(data) ? data : []) {
    const t = row?.attributes ?? {};
    if (t.is_anomalous !== false || typeof t.tx_hash !== "string" || !t.tx_hash ||
        typeof t.block_timestamp !== "string") continue;
    const from = t.from_token_address === mint && t.to_token_address === quoteMint;
    const to = t.to_token_address === mint && t.from_token_address === quoteMint;
    if (!from && !to) continue;
    const price = from ? t.price_from_in_usd : t.price_to_in_usd;
    const volume = t.volume_in_usd;
    const positive = v => typeof v === "string" && /^\d{1,30}(?:\.\d{1,80})?$/.test(v) && /[1-9]/.test(v);
    if (!positive(price) || !positive(volume)) continue;
    const at = Date.parse(t.block_timestamp);
    if (!Number.isFinite(at) || at < now - maxAge * 1000 || at > now + futureTolerance * 1000) continue;
    if (!newest || at > newest.time) newest = {
      time: at, price, hash: t.tx_hash, blockNumber: Number.isSafeInteger(t.block_number) ? t.block_number : null,
    };
  }
  if (!newest) throw new UpstreamError("coingecko", "no fresh non-anomalous trade for this verified pair", url);
  return {source:"coingecko-pro-pool-trade", endpoint:"onchain_pool_trades", id:pool, mint,
    price:newest.price, at:new Date(newest.time).toISOString(), tradeHash:newest.hash, blockNumber:newest.blockNumber,
    note:"Price and timestamp from the same verified-pair trade; not a market-wide mark."};
}

export class UpstreamError extends Error {
  constructor(upstream, message, url) {
    super(`${upstream}: ${message}`);
    this.name = "UpstreamError";
    this.upstream = upstream;
    this.url = url;
  }
}

export function markAgeSeconds(at, now = Date.now()) {
  if (!at) return null;
  const then = Date.parse(at);
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.round((now - then) / 1000));
}
