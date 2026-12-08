// Live token check: can this position be sold inside the loss limit, right now,
// on a verified route? One snapshot, explicit coverage, every number sourced.

import { parseDecimal, formatUnitsRounded } from "../decimal.mjs";
import { swapOutHundredths } from "../cpmm.mjs";
import { tokenMark, onchainTokenMark, proPoolTradeMark, quoteMark, markAgeSeconds, coinGeckoConfig, UpstreamError } from "./marks.mjs";
import { poolTradeMark } from "./geckoterminal.mjs";
import { makeRpc, RpcError } from "./rpc.mjs";
import { QUOTES, quoteFor } from "./quotes.mjs";
import { discover } from "./discovery.mjs";
import { verifyPools } from "./exact.mjs";
import { discoverRaydium } from "./discovery.mjs";
import { shouldAskRaydium, mergeCandidates, cpmmOnly, classifyFailures, unmodeledRaydiumCoverage } from "./candidates.mjs";
import { recordedPoolFor } from "./recorded.mjs";
import { scrub } from "./scrub.mjs";
import { minProceedsRaw, notionalToTokenRaw } from "../sizing.mjs";

import { positionLimit } from "./position-limit.mjs";
import { stressScenario, userShare } from "../stress/withdrawal.mjs";

export { scrub };

/** Venue label for a candidate that failed verification. */
export function venueLabelFor(error) {
  const message = String(error);
  if (/not a CPMM pool/i.test(message)) return "Not a CPMM pool";
  if (/account missing|timed out|deadline/i.test(message)) return "Unverified pool";
  return "Raydium CPMM";
}

const REQUEST_BUDGET_MS = 12000; // browser deadline is 18s; leave room to render
const PER_CALL_MS = 4000;
const MIN_CALL_MS = 250;
const FUTURE_TOLERANCE_S = 60;
const MARK_MAX_AGE = 300; // CoinGecko market marks
const TRADE_REFERENCE_MAX_AGE = 900; // last-trade references trade less often
const MATERIAL_SHARE = 0.01; // an unmodelled venue holding 1% of the position matters
const ROUTE_CREDIBLE_SHARE = 0.25; // below this, the modelled route is not the market

const pct = (part, whole) => (whole === 0n ? 0 : Number((part * 10_000n) / whole) / 100);

/**
 * One request deadline for every source this check touches, RPC included.
 * Identical reads (same method, URL and body) are fetched once and buffered, so
 * two readers of the same pool-trades URL each get a usable body. JSON-RPC
 * POSTs differ by body, so each is fetched and bounded separately.
 */
export function boundedFetch(fetchImpl, budgetMs = REQUEST_BUDGET_MS) {
  const started = Date.now();
  const deadline = started + budgetMs;
  const memo = new Map();
  const rateLimitedHosts = new Set();

  const keyOf = (url, options) => `${options.method ?? "GET"} ${url} ${options.body ?? ""}`;

  const buffered = (entry) =>
    entry.then((cached) => {
      const empty = cached.body === "" && [204, 205, 304].includes(cached.status);
      return new Response(empty ? null : cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers: cached.headers,
      });
    });

  const wrapped = (url, options = {}) => {
    const key = keyOf(url, options);
    if (memo.has(key)) return buffered(memo.get(key));
    const remaining = deadline - Date.now();
    if (remaining <= MIN_CALL_MS) {
      return Promise.reject(new UpstreamError("budget", "deadline exceeded before this source answered", "budget"));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(PER_CALL_MS, remaining));
    const entry = (async () => {
      try {
        const res = await fetchImpl(url, { ...options, signal: controller.signal });
        if (res.status === 429) rateLimitedHosts.add(new URL(url).host);
        const body = await res.text();
        return { status: res.status, statusText: res.statusText, headers: [...(res.headers ?? [])], body };
      } finally {
        clearTimeout(timer);
      }
    })();
    memo.set(key, entry);
    return buffered(entry);
  };
  wrapped.budgetRemaining = () => Math.max(0, deadline - Date.now());
  wrapped.wasRateLimited = (url) => rateLimitedHosts.has(new URL(url).host);
  return wrapped;
}

async function markFor({ mint, pool, quoteMint, now, fetchImpl, coinGecko, kind = "token" }) {
  const attempts = [];
  const rejected = [];
  if (kind === "token") {
    let marketThrottled = false;
    if (fetchImpl.wasRateLimited?.(coinGecko.base)) {
      marketThrottled = true;
      attempts.push("coingecko: rate limited (429) earlier in this request");
    } else {
      try {
        const mark = await tokenMark({ mint, fetchImpl, coinGecko });
        if (ageOf(mark, now).fresh) return mark;
        rejected.push(mark);
      } catch (error) {
        attempts.push(scrub(error.message));
      }
    }
    // An unlisted mint still has an onchain reference, but only on the Pro plan
    // and only when this host has not already refused us for rate in this request.
    if (!marketThrottled) {
      try {
        const mark = await onchainTokenMark({ mint, fetchImpl, coinGecko });
        if (ageOf(mark, now).fresh) return mark;
        rejected.push(mark);
      } catch (error) {
        attempts.push(scrub(error.message));
      }
    }
    if (pool && quoteMint && coinGecko.plan === "pro" && coinGecko.apiKey && !fetchImpl.wasRateLimited?.(coinGecko.base)) {
      try {
        return await proPoolTradeMark({ mint, quoteMint, pool, now, maxAge: TRADE_REFERENCE_MAX_AGE, futureTolerance: FUTURE_TOLERANCE_S, fetchImpl, coinGecko });
      } catch (error) {
        attempts.push(scrub(error.message));
      }
    }
    if (pool) {
      try {
        const mark = await poolTradeMark({ mint, pool, fetchImpl });
        if (ageOf(mark, now).fresh) return mark;
        rejected.push(mark);
      } catch (error) {
        attempts.push(scrub(error.message));
      }
    }
    if (rejected.length) return rejected[0]; // diagnostic only; checkToken refuses it
    throw new UpstreamError("marks", attempts.join("; ") || "no mark available", "marks");
  }
  const quote = QUOTES.find((q) => q.mint === mint) ?? null;
  try {
    if (fetchImpl.wasRateLimited?.(coinGecko.base)) throw new UpstreamError("coingecko", "rate limited (429) earlier in this request", "coingecko");
    return await quoteMark({ id: quote?.coingeckoId ?? "usd-coin", fetchImpl, coinGecko });
  } catch {
    // fall through to the independent onchain reference
  }
  if (pool) return poolTradeMark({ mint, pool, fetchImpl });
  throw new UpstreamError("marks", "no quote mark available", "marks");
}

function ageOf(mark, now) {
  const age = markAgeSeconds(mark.at, now);
  const limit = mark.source === "geckoterminal-pool-trade" || mark.source === "coingecko-onchain" || mark.source === "coingecko-pro-pool-trade" ? TRADE_REFERENCE_MAX_AGE : MARK_MAX_AGE;
  const then = mark.at ? Date.parse(mark.at) : NaN;
  const future = Number.isFinite(then) ? then > now + FUTURE_TOLERANCE_S * 1000 : false;
  return { age, limit, future, fresh: age !== null && age <= limit && !future };
}

export async function checkToken({
  mint,
  sizeUsd,
  lossBps,
  stressBps = null,
  fetchImpl = fetch,
  rpcUrl,
  now = () => Date.now(),
  rpc: injectedRpc,
  providers: providerConfig = {},
  recorded: recordedSnapshot = null,
  budgetMs = REQUEST_BUDGET_MS,
} = {}) {
  const request = { mint, sizeUsd: String(sizeUsd), lossBps: String(lossBps), quote: "USDC|USDT" };
  const errors = [];
  const limitations = [];

  const stress = stressBps == null ? null : userShare(stressBps);
  let sizeRaw;
  let limit;
  try {
    if (stress && !stress.ok) throw new Error("withdrawal scenario outside 1..9900 bps");
    const size = parseDecimal(request.sizeUsd);
    const bps = parseDecimal(request.lossBps);
    if (size.num <= 0n) throw new Error("size must be positive");
    if (bps.den !== 1n || bps.num < 0n || bps.num > 10_000n) throw new Error("lossBps must be an integer 0..10000");
    sizeRaw = (size.num * 1_000_000n) / size.den;
    limit = bps.num;
  } catch (error) {
    return incomplete(request, { errors: [`invalid input: ${scrub(error.message)}`], limitations: ["nothing was read upstream"] });
  }

  // A recording is optional and injected; nothing is read from a filesystem here.
  const recorded = recordedPoolFor(mint, recordedSnapshot?.rows ?? []);
  const recordedSlot = recorded?.slot ?? null;

  const clock = typeof now === "function" ? now() : now;

  // Reserves need an explicit endpoint. There is no public default: a deployment
  // without one fails closed instead of quietly using a shared rate-limited node.
  const endpoint = rpcUrl ?? providerConfig.rpc?.url ?? null;
  let rpc = injectedRpc ?? null;
  if (!rpc && !endpoint) {
    return incomplete(request, {
      mode: recorded ? "recorded-available" : "live",
      slot: recordedSlot,
      ...(recorded ? { recorded: { slot: recordedSlot, source: recorded.source } } : {}),
      errors: ["no Solana RPC endpoint configured, so reserves cannot be verified"],
      limitations: [
        recorded ? `a recorded snapshot exists at slot ${recordedSlot} and can be replayed offline` : "no recorded snapshot exists for this mint",
        "nothing is modelled from unverified reserves",
      ],
    });
  }

  // One deadline starts here and covers discovery and reserve reads as well as marks.
  const http = boundedFetch(fetchImpl, budgetMs);
  if (!rpc) rpc = makeRpc({ url: endpoint, fetchImpl: http });
  const coinGecko = coinGeckoConfig(providerConfig.coinGecko ?? {});
  const evidenceLabel = "solana-mainnet";

  // The explicitly configured pair takes the scoped path before general discovery.
  const tryInterval = async () => {
    const cfg = providerConfig.clmmInterval;
    if (!cfg?.load || mint !== cfg.mint) return null;
    const pool = cfg.poolId, quoteMint = cfg.quoteMint;
    const scope = "ONE_VERIFIED_CLMM_INTERVAL";
    const limitations = [
      "One Raydium concentrated liquidity pool is modeled; this is not a token-wide estimate.",
      "The hypothetical reduces active liquidity in the verified price range. It is not a forecast or a claim that an LP withdrew.",
    ];
    const unavailable = () => incomplete(request, {
      modelScope: scope, errors: ["A verified estimate was unavailable: pool data, USD marks, or the requested size may be outside coverage."], limitations,
    });
    try {
      const interval = await cfg.load({ rpc, poolId: pool, inputMint: mint, quoteMint });
      const [token, quote] = await Promise.all([
        markFor({ mint, pool, quoteMint, now:clock, fetchImpl:http, coinGecko }),
        quoteMark({ id:quoteFor(quoteMint)?.coingeckoId ?? "usd-coin", fetchImpl:http, coinGecko }),
      ]);
      const tokenAge=ageOf(token,clock), quoteAge=ageOf(quote,clock);
      if (!tokenAge.fresh || tokenAge.future || !quoteAge.fresh || quoteAge.future) {
        return incomplete(request,{ modelScope:scope, errors:["This pool needs fresh USD marks for both tokens."],limitations });
      }
      const amountInRaw = notionalToTokenRaw(sizeRaw,token.price,interval.mintDecimals).toString();
      const base = interval.quote({amountInRaw});
      const before = usdFromQuote(BigInt(base.amountOutRaw),interval.quoteDecimals,quote.price);
      const floor = floorFor(sizeRaw,limit);
      const usd = n => formatUnitsRounded(n,6,2);
      let scenario;
      if (stress) {
        try {
          const after = interval.quote({amountInRaw,withdrawalBps:Number(stressBps)});
          const out = usdFromQuote(BigInt(after.amountOutRaw),interval.quoteDecimals,quote.price);
          scenario = {status:"MODELED",hypothetical:true,basis:"USER_SELECTED",kind:"ACTIVE_LIQUIDITY",pool,slot:interval.slot,
            withdrawalBps:Number(stressBps),baselineUsd:usd(before),stressedUsd:usd(out),stressedQuoteRaw:after.amountOutRaw,clearsFloor:out>=floor};
        } catch { scenario={status:"UNAVAILABLE",hypothetical:true,kind:"ACTIVE_LIQUIDITY"}; }
      }
      return { ok:true,verdict:before>=floor?"PASS":"ROUTE_MISS",request,modelScope:scope,slot:interval.slot,mode:"live",
        chosen:pool, venues:[{pool,quoteMint,venue:"Raydium CLMM",status:"verified",slot:interval.slot,
          feeBps:interval.feeMillionths/100,modeledProceeds:{quoteRaw:base.amountOutRaw,usd:usd(before)}}],
        coverage:{complete:false,modelled:1}, marks:{token:describeMark(token,tokenAge),quote:describeMark(quote,quoteAge)},
        floor:{lossBps:Number(limit),usd:usd(floor)}, ...(scenario?{scenario}:{}),
        evidence:{rpc:evidenceLabel,calls:rpc.calls??null,slot:interval.slot}, limitations,errors:[]};
    } catch { return unavailable(); }
  };

  // A known interval needs exactly two reserve reads. Trying unsupported CPMM
  // candidates first can exhaust the check budget before this route runs.
  const scopedInterval = await tryInterval();
  if (scopedInterval) return scopedInterval;

  // Discovery is provider-injected and ordered narrowest-first; reserves are then
  // verified on-chain at one slot per pool. No account scanning is used.
  const providers = providerConfig.discovery ?? {};
  let found;
  try {
    found = await discover({ mint, fetchImpl: http, coinGecko, providers });
  } catch (error) {
    found = { candidates: [], attempted: [{ provider: "discovery", ok: false, reason: scrub(error.message) }], coverage: [], coverageOk: false, truncated: false, partial: false, source: null };
  }

  const candidates = found.candidates ?? [];
  let pools = [];
  let snapshotSlot = null;
  let rpcFailed = null;

  if (candidates.length > 0) {
    try {
      pools = await verifyPools(rpc, candidates.map((c) => c.pool), { mint, quoteMints: QUOTES.map((q) => q.mint) });
      snapshotSlot = pools.find((p) => p.slot != null)?.slot ?? null;
    } catch (error) {
      rpcFailed = scrub(error instanceof RpcError ? error.message : error.message);
    }
  }

  if (candidates.length === 0) {
    return incomplete(request, {
      mode: recorded ? "recorded-available" : "live",
      slot: recordedSlot,
      ...(recorded ? { recorded: { slot: recordedSlot, source: recorded.source } } : {}),
      errors: [
        found.attempted?.some((a) => a.ok === false)
          ? `discovery unavailable: ${found.attempted.filter((a) => !a.ok).map((a) => a.provider).join(", ")}`
          : "no Raydium CPMM pool holds this mint with a verified quote token",
      ],
      limitations: [
        ...unmodeledRaydiumCoverage(found.coverage),
        found.truncated ? "the pool listing was a single full page, so candidates may be missing" : "discovery returned no CPMM candidate for this pair",
        recorded ? `a recorded snapshot exists at slot ${recordedSlot} and can be replayed offline` : "no recorded snapshot exists for this mint",
        "an unsupported route is not evidence the token cannot be sold",
      ],
      evidence: { rpc: evidenceLabel, calls: rpc.calls ?? null, slot: null, providers: found.attempted ?? [] },
    });
  }

  if (rpcFailed) {
    return incomplete(request, {
      mode: recorded ? "recorded-available" : "live",
      slot: recordedSlot,
      ...(recorded ? { recorded: { slot: recordedSlot, source: recorded.source } } : {}),
      errors: [`reserve verification unavailable: ${rpcFailed}`],
      limitations: [
        recorded
          ? `a recorded snapshot exists at slot ${recordedSlot}; the live route cannot be verified from this deployment`
          : "no recorded snapshot exists for this mint, so no route can be shown",
        "nothing is modelled from unverified reserves",
      ],
      evidence: { rpc: evidenceLabel, calls: rpc.calls ?? null, slot: null, providers: found.attempted ?? [] },
    });
  }

  // Bounded fallback: CoinGecko cannot say whether a generic "raydium" row is a
  // CPMM pool — only the on-chain owner can. Ask Raydium's index once, and only
  // when nothing verified, because that index carries the authoritative programId.
  let askedRaydium = found.source === "raydium";
  if (shouldAskRaydium({ source: found.source, verifiedCount: pools.filter((p) => !p.error).length, alreadyAsked: askedRaydium, providers })) {
    askedRaydium = true;
    try {
      const extra = await discoverRaydium({ mint, fetchImpl: http });
      const known = new Set(candidates.map((c) => c.pool));
      found.coverage = mergeCandidates(found.coverage ?? [], extra.pools ?? []);
      found.partial = Boolean(found.partial || extra.truncated);
      const merged = mergeCandidates(candidates, cpmmOnly(extra.pools ?? []));
      const added = merged.filter((c) => !known.has(c.pool));
      if (added.length > 0) {
        const more = await verifyPools(rpc, added.map((c) => c.pool), { mint, quoteMints: QUOTES.map((q) => q.mint) });
        pools = [...pools, ...more];
        snapshotSlot = pools.find((p) => p.slot != null)?.slot ?? snapshotSlot;
        found.candidates = merged;
        found.partial = Boolean(found.partial || extra.truncated);
        found.attempted = [...(found.attempted ?? []), { provider: "raydium-fallback", ok: true, partial: Boolean(extra.truncated) }];
      } else {
        found.attempted = [...(found.attempted ?? []), { provider: "raydium-fallback", ok: true, partial: Boolean(extra.truncated) }];
      }
    } catch (error) {
      found.attempted = [...(found.attempted ?? []), { provider: "raydium-fallback", ok: false, reason: scrub(error.message) }];
    }
  }
  const usable = pools.filter((p) => !p.error);
  if (usable.length === 0) {
    return incomplete(request, {
      mode: recorded ? "recorded-available" : "live",
      slot: recordedSlot,
      ...(recorded ? { recorded: { slot: recordedSlot, source: recorded.source } } : {}),
      errors: ["every CPMM candidate failed verification"],
      limitations: [
        ...unmodeledRaydiumCoverage(found.coverage),
        "a missing estimate does not establish that the token cannot be sold",
        scrub(pools.map((p) => `${p.address}: ${p.error}`).join("; ")).slice(0, 300),
        recorded ? `a recorded snapshot exists at slot ${recordedSlot} and can be replayed offline` : "no recorded snapshot exists for this mint",
      ],
      evidence: { rpc: evidenceLabel, calls: rpc.calls ?? null, slot: snapshotSlot, providers: found.attempted ?? [] },
    });
  }
  const { wrongProgram, unverified: unsupportedPools } = classifyFailures(pools);
  if (wrongProgram.length > 0) limitations.push(`${wrongProgram.length} listed venue(s) for this pair are not CPMM pools`);

  // Marks for every quote mint actually present, each freshness-checked separately.
  const quoteMints = [...new Set(usable.map((p) => p.quoteMint))];
  const quoteMarks = new Map();
  for (const quoteMint of quoteMints.length ? quoteMints : [QUOTES[0].mint]) {
    const quote = quoteFor(quoteMint);
    try {
      if (http.wasRateLimited(coinGecko.base)) throw new UpstreamError("coingecko", "rate limited (429) earlier in this request", "coingecko");
      quoteMarks.set(quoteMint, await quoteMark({ id: quote?.coingeckoId ?? "usd-coin", fetchImpl: http, coinGecko }));
      continue;
    } catch (error) {
      const poolForQuote = usable.find((p) => p.quoteMint === quoteMint)?.address;
      if (poolForQuote) {
        try {
          quoteMarks.set(quoteMint, await poolTradeMark({ mint: quoteMint, pool: poolForQuote, fetchImpl: http }));
          continue;
        } catch (fallbackError) {
          quoteMarks.set(quoteMint, { error: scrub(fallbackError.message) });
          continue;
        }
      }
      quoteMarks.set(quoteMint, { error: scrub(error.message) });
    }
  }

  const poolHint = usable[0]?.address ?? null;
  let tokenM;
  try {
    tokenM = await markFor({ mint, pool: poolHint, quoteMint: usable[0]?.quoteMint, fetchImpl: http, coinGecko, now: clock });
  } catch (error) {
    const message = scrub(error.message);
    const rateLimited = /429|rate limited/.test(message);
    // Keep a specific refusal visible; use the short banner only when rate limiting
    // is all we learned (no source said anything more useful).
    const specific = /onchain|not listed|not a plain decimal|not positive|timestamp|no fresh non-anomalous/.test(message);
    const clean = rateLimited && !specific ? "price source unavailable (rate limited); no fresh fallback answered in time" : message;
    return incomplete(request, { errors: [clean], limitations: ["no usable token mark within the request budget"] });
  }

  const tokenAge = ageOf(tokenM, clock);
  if (!tokenAge.fresh || tokenAge.future) {
    return incomplete(request, {
      marks: { token: describeMark(tokenM, tokenAge), quotes: [], quote: describeMark(tokenM, tokenAge) },
      reason: tokenAge.future ? "FUTURE_TOKEN_MARK" : "STALE_TOKEN_MARK",
      errors: [tokenAge.future ? "mark is materially future-dated" : `stale token mark: ${tokenAge.age}s (limit ${tokenAge.limit}s)`],
      limitations: ["a stale or future-dated mark would misprice the position, so nothing was modelled"],
    });
  }

  const freshQuotes = [];
  for (const [quoteMint, mark] of quoteMarks) {
    if (mark.error) continue;
    const age = ageOf(mark, clock);
    if (!age.fresh || age.future) continue;
    freshQuotes.push({ quoteMint, mark, age });
  }
  if (freshQuotes.length === 0) {
    return incomplete(request, {
      marks: { token: describeMark(tokenM, tokenAge), quotes: [], quote: describeMark(tokenM, tokenAge) },
      reason: "NO_FRESH_QUOTE_MARK",
      errors: ["no fresh quote mark for any settled stablecoin"],
      limitations: ["without a fresh quote mark the proceeds cannot be converted to USD"],
    });
  }

  // Coverage: venues we do not model, and discovery we could not complete.
  let coverage = found.coverage ?? [];
  let coverageOk = Boolean(found.coverageOk);
  if (!coverageOk) {
    limitations.push(
      (found.coverageSources ?? []).length === 0 && found.source === "raydium"
        ? "only Raydium's own index answered, so venues outside Raydium cannot be ruled out"
        : "venue coverage could not be listed, so unmodelled pools cannot be ruled out",
    );
  }
  if (found.truncated || found.partial) {
    coverageOk = false;
    limitations.push(found.truncated
      ? "the pool listing was a single full page, so candidates and coverage may be missing"
      : "a single-page venue listing may be partial, so unmodelled pools cannot be ruled out");
  }
  const venues = [];
  for (const pool of pools) {
    if (pool.error) {
      venues.push({
        // A different owner is not a Raydium CPMM venue; say what was actually found.
        venue: venueLabelFor(pool.error),
        pool: pool.address,
        status: "unsupported",
        reason: scrub(pool.error),
        feeBps: pool.config?.tradeFeeBps ?? null,
        slot: pool.slot ?? snapshotSlot,
      });
      continue;
    }
    const quote = freshQuotes.find((q) => q.quoteMint === pool.quoteMint);
    if (!quote) {
      venues.push({
        venue: "Raydium CPMM",
        pool: pool.address,
        quoteMint: pool.quoteMint,
        status: "unsupported",
        reason: "no fresh USD mark for this pool's stablecoin",
        feeBps: pool.config.tradeFeeBps,
        slot: pool.slot ?? snapshotSlot,
      });
      continue;
    }
    const tokenRaw = notionalToTokenRaw(sizeRaw, tokenM.price, pool.tokenDecimals);
    const outRaw = swapOutHundredths({
      reserveIn: pool.reserveToken,
      reserveOut: pool.reserveQuote,
      amountIn: tokenRaw,
      feeHundredthsBps: BigInt(Math.round(pool.config.tradeFeeBps * 100)),
    });
    const usd = usdFromQuote(outRaw, pool.quoteDecimals, quote.mark.price);
    venues.push({
      venue: "Raydium CPMM",
      pool: pool.address,
      quoteMint: pool.quoteMint,
      status: "verified",
      feeBps: pool.config.tradeFeeBps,
      reserves: { tokenRaw: pool.reserveToken.toString(), quoteRaw: pool.reserveQuote.toString() },
      modeledProceeds: { quoteRaw: outRaw.toString(), usd: formatUnitsRounded(usd, 6, 2) },
      usedMark: { source: quote.mark.source, at: quote.mark.at, usd: quote.mark.price, id: quote.mark.id, tradeHash: quote.mark.tradeHash ?? null },
      clearsFloor: usd >= floorFor(sizeRaw, limit),
      tokenRaw: tokenRaw.toString(),
      tokens: formatUnitsRounded(tokenRaw, pool.tokenDecimals, pool.tokenDecimals),
      slot: pool.slot ?? snapshotSlot,
      _usd: usd,
    });
  }

  const verified = venues.filter((v) => v.status === "verified").sort((a, b) => (b._usd > a._usd ? 1 : b._usd < a._usd ? -1 : 0));
  const modelled = new Set(verified.map((v) => v.pool));
  const unmodelled = coverage.filter((c) => !modelled.has(c.pool));
  const unknownDepth = unmodelled.filter((c) => c.reserveUsd === null);
  const materialUnmodelled = unmodelled.filter((c) => c.reserveUsd !== null && c.reserveUsd * 1e6 >= Number(sizeRaw) * MATERIAL_SHARE);
  if (unknownDepth.length > 0) {
    limitations.push(`listing depth unavailable for ${unknownDepth.length} unmodelled venue(s)`);
  }
  // A readable reserve can still lack a usable USD conversion. We cannot
  // safely downgrade such a route to immaterial without a verified mark.
  const unpricedPools = pools.filter((p) => !p.error && !modelled.has(p.address));
  if (unpricedPools.length > 0) {
    coverageOk = false;
    limitations.push("verified reserves on at least one route lack a fresh quote mark");
  }
  const floor = floorFor(sizeRaw, limit);

  if (verified.length === 0) {
    return incomplete(request, {
      marks: { token: describeMark(tokenM, tokenAge), quotes: freshQuotes.map((q) => ({ quoteMint: q.quoteMint, ...describeMark(q.mark, q.age) })) },
      venues: venues.map(strip),
      evidence: { rpc: evidenceLabel, calls: rpc.calls ?? null, slot: snapshotSlot },
      errors: ["no enabled CPMM route with a fresh mark and readable reserves"],
      limitations: [
        ...limitations,
        materialUnmodelled.length > 0
          ? `unmodelled venues hold material depth: ${materialUnmodelled.map((c) => `${c.dex ?? "unknown"} ${c.pool}`).join(", ")}`
          : "the CPMM scan is not the whole market",
        "an unsupported route is not evidence the token cannot be sold",
      ],
    });
  }

  const best = verified[0];
  const others = verified.slice(1);
  const materialSiblings = others.filter((v) => Math.abs(pct(best._usd - v._usd, best._usd || 1n)) <= 5);
  if (materialSiblings.length > 0) limitations.push(`material CPMM sibling route(s) within 5%: ${materialSiblings.map((v) => v.pool).join(", ")}`);
  for (const c of materialUnmodelled) {
    limitations.push(`unmodelled venue holds material depth: ${c.dex ?? "unknown"} ${c.pool} (~$${Math.round(c.reserveUsd).toLocaleString("en-US")})`);
  }

  const routeShare = Number((best._usd * 100n) / (sizeRaw || 1n));
  // A miss is route-specific: a token-wide FAIL needs complete coverage and a credible route.
  const ambiguous = !coverageOk || unsupportedPools.length > 0 || materialUnmodelled.length > 0 || unknownDepth.length > 0;
  const credible = routeShare >= ROUTE_CREDIBLE_SHARE * 100;
  let verdict;
  if (best._usd >= floor) {
    verdict = "PASS";
  } else if (ambiguous || !credible) {
    verdict = "COVERAGE_INCOMPLETE";
    errors.push(
      !coverageOk
        ? "venue coverage is incomplete, so a route miss cannot be read as a token-wide result"
        : unsupportedPools.length > 0
          ? "a CPMM pool for this pair could not be verified, so a route miss cannot be read as token-wide"
          : unknownDepth.length > 0
            ? "the best verified route misses the floor while depth is unknown for unmodelled venues"
            : materialUnmodelled.length > 0
              ? "the best verified route misses the floor while material venues remain unmodelled"
              : `the best verified single route returns only ${routeShare.toFixed(2)}% of the position, so it is not the market for this size`,
    );
  } else {
    verdict = "FAIL";
    errors.push(`route-specific miss: the best verified single route returns ${formatUnitsRounded(best._usd, 6, 2)} USD against a ${formatUnitsRounded(floor, 6, 2)} USD floor; this is a venue estimate, not a token-wide conclusion`);
  }

  if (!stress) limitations.push("no hypothetical withdrawal was requested; current-instant modeled proceeds only");
  else limitations.push("withdrawal is user-selected and hypothetical; only the chosen verified pool is stressed");
  limitations.push("one snapshot only: reserves can change before any transaction lands");
  if (tokenM.source === "geckoterminal-pool-trade" || tokenM.source === "coingecko-onchain" || freshQuotes.some((q) => q.mark.source === "geckoterminal-pool-trade")) {
    limitations.push(`at least one mark is ${tokenM.source === "coingecko-onchain" ? "a CoinGecko onchain reference" : "a GeckoTerminal pool-trade reference"}, not a market-wide price`);
  }

  const chosenQuote = freshQuotes.find((q) => q.quoteMint === best.quoteMint) ?? freshQuotes[0];
  const chosenPool = pools.find((p) => p.address === best.pool);
  const sizeFor = (reserveToken, reserveQuote) => {
    const result = positionLimit({
      reserveToken, reserveQuote, tokenPrice: tokenM.price, quotePrice: chosenQuote.mark.price,
      tokenDecimals: chosenPool.tokenDecimals, quoteDecimals: chosenPool.quoteDecimals,
      feeHundredthsBps: BigInt(Math.round(chosenPool.config.tradeFeeBps * 100)), lossBps: limit,
    });
    if (result.cents === undefined) return { status: result.status };
    const sizeRaw = result.cents * 10_000n;
    const floorAtSize = (sizeRaw * (10_000n - limit)) / 10_000n;
    return {
      status: result.status,
      usd: formatUnitsRounded(sizeRaw, 6, 2),
      // Proceeds at that same size, from the same snapshot and fee: no new read.
      ...(result.usdOut === undefined ? {} : { proceedsUsd: formatUnitsRounded(result.usdOut, 6, 2) }),
      floorUsd: formatUnitsRounded(floorAtSize, 6, 2),
    };
  };
  const currentPositionLimit = sizeFor(chosenPool.reserveToken, chosenPool.reserveQuote);
  let scenario;
  if (stress) {
    try {
      const modeled = stressScenario({
        reserves: [chosenPool.reserveToken, chosenPool.reserveQuote],
        amountIn: BigInt(best.tokenRaw),
        feeHundredthsBps: BigInt(Math.round(chosenPool.config.tradeFeeBps * 100)),
        share: stress.share,
      });
      if (modeled.before.out.toString() !== best.modeledProceeds.quoteRaw) throw new Error("baseline mismatch");
      const afterUsd = usdFromQuote(modeled.after.out, chosenPool.quoteDecimals, chosenQuote.mark.price);
      scenario = {
        status: "MODELED", hypothetical: true, basis: "USER_SELECTED",
        pool: best.pool, slot: best.slot ?? snapshotSlot, withdrawalBps: Number(stressBps),
        baselineUsd: formatUnitsRounded(best._usd, 6, 2),
        stressedUsd: formatUnitsRounded(afterUsd, 6, 2),
        stressedQuoteRaw: modeled.after.out.toString(),
        clearsFloor: afterUsd >= floor,
        positionLimit: sizeFor(modeled.after.reserveIn, modeled.after.reserveOut),
      };
    } catch {
      scenario = { status: "UNAVAILABLE", hypothetical: true };
    }
  }
  return {
    ok: verdict !== "COVERAGE_INCOMPLETE",
    verdict,
    request,
    slot: best.slot ?? snapshotSlot,
    marks: {
      token: describeMark(tokenM, tokenAge),
      quotes: freshQuotes.map((q) => ({ quoteMint: q.quoteMint, ...describeMark(q.mark, q.age) })),
      quote: describeMark(chosenQuote.mark, chosenQuote.age),
    },
    amount: { tokensRaw: best.tokenRaw, tokens: best.tokens, decimals: pools.find((p) => p.address === best.pool)?.tokenDecimals ?? null, usd: formatUnitsRounded(sizeRaw, 6, 2) },
    floor: { lossBps: Number(limit), usd: formatUnitsRounded(floor, 6, 2) },
    venues: venues.map(strip),
    chosen: best.pool,
    chosenRoute: { pool: best.pool, quoteMint: best.quoteMint, slot: best.slot ?? snapshotSlot, mark: describeMark(chosenQuote.mark, chosenQuote.age) },
    evidence: {
      rpc: evidenceLabel,
      calls: rpc.calls ?? null,
      slot: snapshotSlot,
      sources: [
        { name: tokenM.source, detail: tokenM.id ? `pool ${tokenM.id}` : `mint ${mint}`, at: tokenM.at, tradeHash: tokenM.tradeHash ?? null },
        ...freshQuotes.map((q) => ({ name: q.mark.source, detail: `${QUOTES.find((x) => x.mint === q.quoteMint)?.symbol ?? "quote"} mark`, at: q.mark.at })),
        { name: "solana-rpc", detail: "getMultipleAccounts: pool, vaults and config in one batch", slot: snapshotSlot },
      ],
    },
    mode: "live",
    positionLimit: currentPositionLimit,
    ...(scenario ? { scenario } : {}),
    providers: found.attempted ?? [],
    coverage: { listed: coverage.length, modelled: modelled.size, complete: coverageOk && unknownDepth.length === 0, partial: Boolean(found.partial), unknownDepthUnmodelled: unknownDepth.length, materialUnmodelled: materialUnmodelled.map((c) => ({ pool: c.pool, dex: c.dex, reserveUsd: Math.round(c.reserveUsd) })) },
    limitations,
    errors,
  };
}

function floorFor(sizeRaw, limit) {
  return minProceedsRaw(sizeRaw, limit);
}

function usdFromQuote(rawQuote, quoteDecimals, quotePrice) {
  const price = parseDecimal(quotePrice);
  const scale = 10n ** BigInt(quoteDecimals);
  return (rawQuote * price.num * 1_000_000n) / (price.den * scale);
}

function describeMark(mark, age) {
  return {
    usd: mark.price,
    at: mark.at,
    source: mark.source,
    ageSeconds: age.age,
    id: mark.id,
    mint: mark.mint ?? null,
    tradeHash: mark.tradeHash ?? null,
    blockNumber: mark.blockNumber ?? null,
    note: mark.note ?? null,
  };
}

function strip({ _usd, ...rest }) {
  return rest;
}

function incomplete(request, { marks = null, venues = null, evidence = null, errors = [], limitations = [], reason = null, mode = "live", slot = null, recorded = null, modelScope = null } = {}) {
  return {
    mode,
    ok: false,
    verdict: "COVERAGE_INCOMPLETE",
    request,
    slot,
    ...(recorded ? { recorded } : {}),
    ...(reason ? { reason } : {}),
    ...(modelScope ? { modelScope } : {}),
    marks,
    amount: null,
    floor: null,
    venues,
    chosen: null,
    evidence: evidence ?? { rpc: "solana-mainnet", calls: null, slot },
    limitations,
    errors,
  };
}
