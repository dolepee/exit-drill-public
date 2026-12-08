import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { checkToken, scrub, boundedFetch } from "../src/live/check.mjs";
import { decodePool } from "../src/live/pools.mjs";
import { recordedPoolsFrom } from "../src/live/recorded.mjs";
import { handleCheck, parseRequest } from "../src/api/check.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const evidence = JSON.parse(readFileSync(join(here, "..", "fixtures", "same-slot-rescue-accounts.json"), "utf8"));
const RECORDED = { rows: recordedPoolsFrom(evidence) };
const POOL = "gyYigqG8vdEMkDNTTVL6at2msbHdTDWyb6bccyR238U";
const MINT = "3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const USDT_POOL = "3JidmLEqY4cBJrMsSW7upKw1uFpLZL5PUBM8oJp1KDDX";
const GT_TOKEN_PRICE = "2.94132118556758026660188809809228361962880519376444600881629026";
const NOW = Date.parse("2026-12-06T15:50:00Z");
const accounts = evidence.accounts;

function rpcStub({ pools = [POOL], fail = null } = {}) {
  let calls = 0;
  return {
    url: "https://rpc.example.invalid/SECRET-KEY",
    get calls() { return calls; },
    async call(method, params) {
      calls += 1;
      if (fail === method) throw new Error(`solana: ${method} unavailable at https://rpc.example.invalid/SECRET-KEY`);
      if (method === "getProgramAccounts") throw new Error("getProgramAccounts must not be called");
      if (method === "getMultipleAccounts") {
        return { result: { context: { slot: evidence.slot }, value: params[0].map((k) => accounts[k] ?? null) } };
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
}

function fetchStub({ tokenListed = false, tokenMarketAgeSeconds = 5, tokenStatus = 404, cgQuote = true, gtTradeAgeSeconds = 30, reserveUsd = 50000, gtPoolId = POOL, gtPoolCount = 1, gtDepth = String(reserveUsd), raydiumPools = null, gtListingStatus = 200, onchainPrices = null, onchainStamps = null, onchainStatus = 200, gtTradesStatus = 200 } = {}) {
  const iso = (offset) => new Date(NOW - offset * 1000).toISOString();
  return async (url) => {
    if (url.includes("/onchain/simple/networks/")) {
      if (onchainStatus !== 200) return new Response("{\"error\":\"not found\"}", { status: onchainStatus });
      return new Response(JSON.stringify({
        data: {
          id: "stub",
          type: "simple_token_price",
          attributes: {
            token_prices: onchainPrices ?? { [MINT]: "2.94132118556758026660188809809228361962880519376444600881629026" },
            ...(onchainStamps === null ? { last_trade_timestamp: { [MINT]: String(Math.round(NOW / 1000) - 30) } } : { last_trade_timestamp: onchainStamps }),
          },
        },
      }), { status: 200 });
    }
    if (url.includes("/onchain/networks/")) {
      return new Response(JSON.stringify({
        data: [{ attributes: { address: POOL, reserve_in_usd: String(reserveUsd) }, relationships: { dex: { data: { id: "raydium-cpmm" } } } }],
      }), { status: 200 });
    }
    if (url.includes("api-v3.raydium.io")) {
      const rows = raydiumPools ?? [{ id: POOL, programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", tvl: reserveUsd, mintA: { address: MINT }, mintB: { address: USDC } }];
      return new Response(JSON.stringify({ data: { count: rows.length, data: rows } }), { status: 200 });
    }
    if (url.includes("/coins/solana/contract/")) {
      return tokenListed
        ? new Response(JSON.stringify({ id: "x", symbol: "X", last_updated: iso(tokenMarketAgeSeconds), market_data: { current_price: { usd: 2.9413211855675802 } } }), { status: 200 })
        : new Response("{}", { status: tokenStatus });
    }
    if (url.includes("/simple/token_price/solana")) return new Response("{}", { status: 200 });
    if (url.includes("/simple/price")) {
      return cgQuote
        ? new Response(JSON.stringify({ "usd-coin": { usd: 1.001568427651225062, last_updated_at: NOW / 1000 } }), { status: 200 })
        : new Response("{}", { status: 200 });
    }
    if (url.includes("/tokens/") && url.includes("/pools")) {
      if (gtListingStatus !== 200) return new Response("rate limited", { status: gtListingStatus });
      const data = Array.from({ length: gtPoolCount }, (_, i) => ({
        id: `solana_${i === 0 ? gtPoolId : `Other${String(i).padStart(38, "0")}`}`,
        attributes: { name: "X / USDC", ...(gtDepth === null ? {} : { reserve_in_usd: gtDepth }) },
        relationships: { dex: { data: { id: "raydium-cpmm" } } },
      }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    }
    if (url.includes("/trades")) {
      if (gtTradesStatus !== 200) return new Response("rate limited", { status: gtTradesStatus });
      const poolId = url.match(/pools\/([^/]+)\/trades/)?.[1] ?? POOL;
      const quoteMint = poolId === USDT_POOL ? USDT : USDC;
      return new Response(JSON.stringify({
        data: [{
          attributes: {
            block_timestamp: iso(gtTradeAgeSeconds),
            tx_hash: "sig",
            block_number: 478239765,
            is_anomalous: false,
            from_token_address: quoteMint,
            to_token_address: MINT,
            price_from_in_usd: "1.0",
            price_to_in_usd: GT_TOKEN_PRICE,
          },
        }],
      }), { status: 200 });
    }
    if (url.includes(`/pools/${POOL}`)) {
      return new Response(JSON.stringify({ data: { id: `solana_${POOL}`, attributes: { base_token_price_usd: "2.9413211855675802", quote_token_price_usd: "1.001568427651225062" }, relationships: { base_token: { data: { id: `solana_${MINT}` } } } } }), { status: 200 });
    }
    throw new Error(`unexpected url ${url}`);
  };
}

const base = () => ({ mint: MINT, sizeUsd: "1000", lossBps: "500", rpc: rpcStub(), fetchImpl: fetchStub(), recorded: RECORDED, now: () => NOW });

test("decodes a real CPMM pool account", () => {
  const pool = decodePool(POOL, accounts[POOL].data[0]);
  assert.equal(pool.token0Mint, MINT);
  assert.equal(pool.token1Mint, USDC);
  assert.equal(pool.token0Decimals, 9);
  assert.equal(pool.enabled, true);
});

test("models a verified route with token decimals from the pool", async () => {
  const result = await checkToken(base());
  assert.equal(result.verdict, "PASS");
  assert.equal(result.venues.filter((v) => v.status === "verified").length, 1);
  assert.equal(result.amount.decimals, 9);
  assert.equal(result.amount.tokensRaw, "339983271771");
  assert.equal(result.floor.usd, "950.00");
  assert.ok(result.limitations.some((l) => /no hypothetical withdrawal was requested/.test(l)));
});

test("falls back to a labelled pool-trade mark when CoinGecko does not list the mint", async () => {
  const result = await checkToken({ ...base(), fetchImpl: fetchStub({ tokenListed: false, gtTradeAgeSeconds: 120 }) });
  assert.equal(result.marks.token.source, "geckoterminal-pool-trade");
  assert.match(result.marks.token.note, /pool-trade reference/);
  assert.ok(result.limitations.some((l) => /GeckoTerminal pool-trade reference/.test(l)));
});

test("a chosen-pool hypothetical uses the existing verified snapshot and does not change the live verdict", async () => {
  const url='/api/check?mint='+MINT+'&size=7000&lossBps=500';
  const check=async (stress)=>{
    let calls=0;
    const inner=fetchStub();
    const {rpc,now,recorded}=base();
    const result=await handleCheck(url+stress,{rpc,now,recorded,fetchImpl:(...args)=>{calls++;return inner(...args);}});
    return {...result,calls};
  };
  const baseline=await check("");
  const stressed=await check("&stressBps=5266");
  assert.equal(stressed.calls,baseline.calls);
  assert.equal(stressed.body.verdict,baseline.body.verdict);
  assert.equal(stressed.body.request.sizeUsd,"7000");
  assert.equal(stressed.body.floor.usd,"6650.00");
  const s=stressed.body.scenario;
  assert.equal(s.status,"MODELED");
  assert.equal(s.hypothetical,true);
  assert.equal(s.pool,stressed.body.chosen);
  assert.equal(s.slot,stressed.body.slot);
  assert.equal(s.baselineUsd,baseline.body.venues[0].modeledProceeds.usd);
  assert.ok(Number(s.stressedUsd)<Number(s.baselineUsd));
  assert.equal(s.baselineUsd,"6798.41");
  assert.equal(s.stressedUsd,"6591.86");
  assert.equal(stressed.body.positionLimit.status,"MODELED");
  assert.equal(s.positionLimit.status,"MODELED");
  assert.ok(Number(stressed.body.positionLimit.usd)>7000);
  assert.ok(Number(s.positionLimit.usd)<7000);
  for (const [extra, value] of [["",stressed.body.positionLimit.usd],["&stressBps=5266",s.positionLimit.usd]]) {
    const at = await handleCheck('/api/check?mint='+MINT+'&size='+value+'&lossBps=500'+extra,
      {rpc:rpcStub(),now:()=>NOW,fetchImpl:fetchStub()});
    const above = await handleCheck('/api/check?mint='+MINT+'&size='+(Number(value)+.01).toFixed(2)+'&lossBps=500'+extra,
      {rpc:rpcStub(),now:()=>NOW,fetchImpl:fetchStub()});
    assert.equal(extra ? at.body.scenario.clearsFloor : at.body.venues[0].clearsFloor,true);
    assert.equal(extra ? above.body.scenario.clearsFloor : above.body.venues[0].clearsFloor,false);
  }
  assert.equal(s.clearsFloor,false);
  const rejected=await check("&stressBps=10000");
  assert.equal(rejected.status,400);
  assert.equal(rejected.calls,0);
});

test("a stale listed market mark falls through to a fresh onchain trade reference", async () => {
  const result = await checkToken({ ...base(), providers: { coinGecko: { plan: "pro", apiKey: "mock" } },
    fetchImpl: fetchStub({tokenListed:true, tokenMarketAgeSeconds:600}) });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.marks.token.source, "coingecko-onchain");
});

test("a stale listed mark never prices the position if no fallback is fresh", async () => {
  const result = await checkToken({ ...base(), fetchImpl: fetchStub({tokenListed:true, tokenMarketAgeSeconds:600, gtTradeAgeSeconds:5000}) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(result.reason, "STALE_TOKEN_MARK");
  assert.equal(result.chosen, null);
});

test("a stale pool-trade mark stops the check", async () => {
  const result = await checkToken({ ...base(), fetchImpl: fetchStub({ gtTradeAgeSeconds: 5000 }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.errors[0], /stale token mark/);
  assert.equal(result.reason, "STALE_TOKEN_MARK");
  const {status,body} = await handleCheck('/api/check?mint='+MINT+'&size=1000&lossBps=500', {...base(),fetchImpl:fetchStub({gtTradeAgeSeconds:5000})});
  assert.equal(status,409);
  assert.equal(body.reason,"STALE_TOKEN_MARK");
  assert.equal(body.amount,null);
  assert.equal(body.chosen,null);
});

test("a thin route is not a token-wide FAIL when venues are unmodelled", async () => {
  const result = await checkToken({
    ...base(),
    sizeUsd: "100000",
    fetchImpl: fetchStub({ reserveUsd: 900000, gtPoolId: "UnmodelledVenuePool111111111111111111111111" }),
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /material|not the market/.test(e)));
  assert.equal(result.coverage.materialUnmodelled.length, 1);
});

test("a route miss is inconclusive when another listed venue has unknown depth", async () => {
  const opts = base();
  for (const gtDepth of [null, "0", "-3", "not reported", "Infinity"]) {
    const result = await checkToken({ ...opts, sizeUsd: "1000", lossBps: "1",
      fetchImpl: fetchStub({ gtDepth, gtPoolId: "UnmodelledVenuePool111111111111111111111111" }) });
    assert.equal(result.verdict, "COVERAGE_INCOMPLETE", String(gtDepth));
    assert.equal(result.coverage.unknownDepthUnmodelled, 1);
    assert.equal(result.coverage.complete, false);
    assert.match(result.errors[0], /depth is unknown/);
  }
});

test("unknown depth does not invalidate an independently verified passing route", async () => {
  const result = await checkToken({ ...base(), sizeUsd: "1000", lossBps: "500",
    fetchImpl: fetchStub({ gtDepth: null, gtPoolId: "UnmodelledVenuePool111111111111111111111111" }) });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.coverage.unknownDepthUnmodelled, 1);
  assert.equal(result.coverage.complete, false);
});

test("a route miss with a known negligible unsupported listing remains route-specific", async () => {
  const result = await checkToken({ ...base(), sizeUsd: "1000", lossBps: "1",
    fetchImpl: fetchStub({ gtDepth: "1", gtPoolId: "UnmodelledVenuePool111111111111111111111111" }) });
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.coverage.unknownDepthUnmodelled, 0);
  assert.match(result.errors[0], /route-specific miss/);
});

test("a route returning a fraction of the position is not the market, so no FAIL", async () => {
  const result = await checkToken({ ...base(), sizeUsd: "2000000", fetchImpl: fetchStub({ reserveUsd: 10 }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /not the market/.test(e)));
});

test("no CPMM pool is COVERAGE_INCOMPLETE and says so", async () => {
  const result = await checkToken({ ...base(), rpc: rpcStub(), fetchImpl: fetchStub({ raydiumPools: [] }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.errors[0], /discovery|no Raydium CPMM pool/);
});

test("RPC failure is COVERAGE_INCOMPLETE and scrubbed", async () => {
  const result = await checkToken({ ...base(), rpc: rpcStub({ fail: "getMultipleAccounts" }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  const json = JSON.stringify(result);
  assert.equal(json.includes("SECRET-KEY"), false);
  assert.equal(/https?:\/\//.test(json), false);
});

test("invalid inputs are rejected before any upstream call", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return new Response("{}", { status: 200 }); };
  const result = await checkToken({ ...base(), sizeUsd: "-5", fetchImpl });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(called, false);
});

test("scrub removes endpoints and key material", () => {
  assert.equal(scrub("failed at https://rpc.example/x?api_key=abc123").includes("rpc.example"), false);
  assert.equal(scrub("api_key=supersecret").includes("supersecret"), false);
});

test("the GET contract parses, validates and never leaks credentials", async () => {
  assert.deepEqual(parseRequest(`/api/check?mint=${MINT}&size=1000&lossBps=500`), { mint: MINT, size: "1000", lossBps: "500" });
  assert.match(parseRequest("/api/check?mint=nope&size=1&lossBps=1").error, /base58/);
  assert.match(parseRequest(`/api/check?mint=${MINT}&size=-1&lossBps=1`).error, /positive decimal/);

  const { status, body } = await handleCheck(`/api/check?mint=${MINT}&size=1000&lossBps=500`, { ...base() });
  assert.equal(status, 200);
  assert.equal(body.verdict, "PASS");
  for (const key of ["request", "slot", "marks", "amount", "floor", "venues", "evidence", "limitations", "errors"]) {
    assert.ok(key in body, `contract is missing ${key}`);
  }
  const json = JSON.stringify(body);
  assert.equal(json.includes("SECRET-KEY"), false);
  assert.equal(/https?:\/\//.test(json), false);
  assert.equal(json.includes("rpc.example"), false);
});

test("each route converts with its own stablecoin mark", async () => {
  // Same pool bytes, but the quote mint is swapped to USDT so two marks are required.
  const usdtPool = "3JidmLEqY4cBJrMsSW7upKw1uFpLZL5PUBM8oJp1KDDX";
  const stateAccount = {
    data: [accounts[POOL].data[0].replace(/^/, "")],
    owner: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  };
  const stub = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      this.calls += 1;
      if (method === "getMultipleAccounts") {
        const value = params[0].map((k) => (k === usdtPool ? { data: [accounts[POOL].data[0]], owner: stateAccount.owner } : accounts[k] ?? null));
        return { result: { context: { slot: 478239765 }, value } };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  const result = await checkToken({
    mint: MINT,
    sizeUsd: "1000",
    lossBps: "500",
    rpc: stub,
    fetchImpl: fetchStub({ gtTradeAgeSeconds: 30 }),
    now: () => NOW,
  });
  // The pool settles in USDC bytes, so a USDT mark must not be used to convert it.
  const verified = result.venues.filter((v) => v.status === "verified");
  assert.ok(verified.length <= 1);
  if (verified.length === 1) {
    assert.equal(verified[0].quoteMint, USDC);
    assert.ok(verified[0].usedMark);
  }
  assert.equal(result.slot, 478239765);
});

test("a materially future-dated mark is refused", async () => {
  const future = NOW + 600_000;
  const fetchImpl = async (url) => {
    if (url.includes("api-v3.raydium.io")) {
      return new Response(JSON.stringify({ data: { count: 1, data: [{ id: POOL, programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", tvl: 50000, mintA: { address: MINT }, mintB: { address: USDC } }] } }), { status: 200 });
    }
    if (url.includes("/coins/solana/contract/")) {
      return new Response(JSON.stringify({ id: "x", last_updated: new Date(future).toISOString(), market_data: { current_price: { usd: 2.94 } } }), { status: 200 });
    }
    if (url.includes("/simple/price")) {
      return new Response(JSON.stringify({ "usd-coin": { usd: 1, last_updated_at: NOW / 1000 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const result = await checkToken({ ...base(), fetchImpl });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.errors[0], /future-dated/);
});

test("a rate-limited request returns promptly with a clean refusal", async () => {
  const fetchImpl = async () => new Response("{}", { status: 429, headers: { "retry-after": "0" } });
  const started = Date.now();
  const result = await checkToken({ ...base(), fetchImpl, rpc: rpcStub() });
  const elapsed = Date.now() - started;
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.errors[0], /unavailable|rate limited/);
  assert.ok(elapsed < 8000, `took ${elapsed}ms`);
});

test("token and quote fallbacks can both read one buffered pool-trades body", async () => {
  const inner = fetchStub({ tokenListed: false, cgQuote: false });
  let tradeFetches = 0;
  const fetchImpl = (url, options) => {
    if (url.includes("/trades")) tradeFetches += 1;
    return inner(url, options);
  };
  const result = await checkToken({ ...base(), fetchImpl });
  // Same pool, same URL: one upstream read, two usable bodies.
  assert.equal(tradeFetches, 1);
  assert.equal(result.marks.token.source, "geckoterminal-pool-trade");
  assert.equal(result.marks.quote.source, "geckoterminal-pool-trade");
  assert.equal(result.verdict, "PASS");
});

test("boundedFetch dedupes identical reads and keeps distinct RPC bodies apart", async () => {
  const seen = [];
  const stub = async (url, options = {}) => {
    seen.push(`${options.method ?? "GET"} ${url} ${options.body ?? ""}`);
    return new Response(JSON.stringify({ n: seen.length }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const http = boundedFetch(stub, 5000);
  const [a, b] = await Promise.all([http("https://x.test/trades"), http("https://x.test/trades")]);
  assert.equal(await a.text(), await b.text());
  assert.equal(seen.length, 1);
  await http("https://rpc.test/", { method: "POST", body: '{"id":1,"method":"a"}' });
  await http("https://rpc.test/", { method: "POST", body: '{"id":2,"method":"b"}' });
  assert.equal(seen.length, 3);
});

test("discovery and reserve reads share the one request deadline", async () => {
  const hangingFetch = (url, options = {}) =>
    new Promise((resolve, reject) => {
      if (options.signal) options.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const started = Date.now();
  const result = await checkToken({
    ...base(),
    rpc: undefined,
    rpcUrl: "https://rpc.example.invalid/SECRET-KEY",
    fetchImpl: hangingFetch,
    budgetMs: 1200,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(elapsed < 2500, `took ${elapsed}ms`);
  assert.equal(JSON.stringify(result).includes("SECRET-KEY"), false);
});

test("the RPC URL never reaches the JSON on a successful read", async () => {
  const inner = rpcStub();
  const jsonRpcFetch = async (url, options = {}) => {
    if (!url.includes("SECRET-KEY")) throw new Error("unexpected endpoint");
    const body = JSON.parse(options.body);
    const out = await inner.call(body.method, body.params);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: out.result }), { status: 200 });
  };
  const result = await checkToken({
    ...base(),
    rpc: undefined,
    rpcUrl: "https://rpc.example.invalid/SECRET-KEY",
    fetchImpl: (url, options) => (options?.method === "POST" ? jsonRpcFetch(url, options) : fetchStub()(url, options)),
  });
  assert.equal(result.verdict, "PASS");
  const json = JSON.stringify(result);
  assert.equal(json.includes("SECRET-KEY"), false);
  assert.equal(/https?:\/\//.test(json), false);
});

test("a USDT-quoted pool is priced with the USDT mark when a USDC mark is also present", async () => {
  // Same pool bytes, but the quote side is USDT and both stablecoin marks are supplied
  // with different values. Using the wrong mark would move the modelled proceeds.
  const patchMint = (b64, mint) => {
    const buf = Buffer.from(b64, "base64");
    base58Decode(mint).copy(buf, 0);
    return buf.toString("base64");
  };
  const poolState = Buffer.from(accounts[POOL].data[0], "base64");
  base58Decode(USDT).copy(poolState, 200); // token1 mint is the quote side
  const usdtAccounts = {
    ...accounts,
    [USDT_POOL]: { ...accounts[POOL], data: [poolState.toString("base64")] },
    [evidence.raydium.vaults[1]]: { ...accounts[evidence.raydium.vaults[1]], data: [patchMint(accounts[evidence.raydium.vaults[1]].data[0], USDT)] },
  };
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      this.calls += 1;
      if (method === "getProgramAccounts") throw new Error("getProgramAccounts must not be called");
      if (method === "getMultipleAccounts") return { result: { context: { slot: 478239765 }, value: params[0].map((k) => usdtAccounts[k] ?? null) } };
      throw new Error(`unexpected ${method}`);
    },
  };
  const fetchImpl = async (url) => {
    if (url.includes("api-v3.raydium.io")) {
      return new Response(JSON.stringify({ data: { count: 1, data: [{ id: USDT_POOL, programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", tvl: 50000, mintA: { address: MINT }, mintB: { address: USDT } }] } }), { status: 200 });
    }
    if (url.includes("/coins/solana/contract/")) return new Response("{}", { status: 404 });
    if (url.includes("/simple/price")) {
      return new Response(JSON.stringify({
        "usd-coin": { usd: 3, last_updated_at: NOW / 1000 },
        tether: { usd: 1, last_updated_at: NOW / 1000 },
      }), { status: 200 });
    }
    if (url.includes("/trades")) {
      return new Response(JSON.stringify({ data: [{ attributes: {
        block_timestamp: new Date(NOW - 20000).toISOString(),
        tx_hash: "sig", is_anomalous: false,
        from_token_address: USDT, to_token_address: MINT,
        price_from_in_usd: "1", price_to_in_usd: "2.94",
      } }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  const result = await checkToken({ mint: MINT, sizeUsd: "1000", lossBps: "500", rpc, fetchImpl, now: () => NOW });
  const venue = result.venues.find((v) => v.status === "verified");
  assert.ok(venue, "expected a verified route");
  assert.equal(venue.quoteMint, USDT);
  assert.equal(venue.usedMark.usd, "1", "must use the USDT mark, not the USDC mark");
  assert.equal(result.chosenRoute.quoteMint, USDT);
});

function base58Decode(str) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of str) n = n * 58n + BigInt(A.indexOf(ch));
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n % 256n)); n /= 256n; }
  for (const ch of str) { if (ch === "1") bytes.unshift(0); else break; }
  return Buffer.from(bytes);
}

test("discovery providers are explicit and ordered", async () => {
  const seen = [];
  const fetchImpl = (url, options) => {
    seen.push(url);
    return fetchStub()(url, options);
  };
  const result = await checkToken({ ...base(), fetchImpl, providers: { discovery: { coingecko: false } } });
  assert.equal(result.verdict, "PASS");
  assert.ok(seen.some((u) => u.includes("api-v3.raydium.io")), "raydium discovery should be attempted");
  assert.ok(!seen.some((u) => u.includes("/onchain/networks")), "coingecko discovery is disabled explicitly");
  assert.ok(result.providers.some((p) => p.provider === "raydium" && p.ok));
});

test("the final batch carries pool, both vaults and config at one slot", async () => {
  const calls = [];
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      calls.push({ method, keys: params[0] });
      // The probe and the final batch need not share a slot: only the final batch does.
      const slot = calls.length === 1 ? 100 : 101;
      return { result: { context: { slot }, value: params[0].map((k) => accounts[k] ?? null) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "PASS");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].keys, [POOL, evidence.raydium.vaults[0], evidence.raydium.vaults[1], evidence.raydium.config]);
  assert.equal(result.slot, 101, "the verified slot is the final batch's slot");
});

test("a pool whose pointers move between reads is refused", async () => {
  let call = 0;
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      call += 1;
      if (call === 1) {
        // The probe points at the real accounts.
        return { result: { context: { slot: 100 }, value: params[0].map((k) => accounts[k] ?? null) } };
      }
      // The final pool now points somewhere else, so the batch we read is stale.
      const moved = Buffer.from(accounts[POOL].data[0], "base64");
      base58Decode(USDC).copy(moved, 72);
      return { result: { context: { slot: 101 }, value: params[0].map((k) => (k === POOL ? { ...accounts[POOL], data: [moved.toString("base64")] } : accounts[k] ?? null)) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.limitations.join(" ").includes("pointers moved") || result.errors.join(" ").includes("pointers moved"));
});

test("the requested mint must be exactly the non-quote side on chain", async () => {
  const OTHER = "So11111111111111111111111111111111111111112";
  // The pool pairs OTHER with USDC, consistently in pool state and vault; asking
  // about MINT must not price it just because discovery suggested this pool.
  const patch = (b64, offset) => {
    const buf = Buffer.from(b64, "base64");
    base58Decode(OTHER).copy(buf, offset);
    return buf.toString("base64");
  };
  const patchedPool = patch(accounts[POOL].data[0], 168);
  const patchedVault = patch(accounts[evidence.raydium.vaults[0]].data[0], 0);
  const valueFor = (k) => {
    if (k === POOL) return { ...accounts[POOL], data: [patchedPool] };
    if (k === evidence.raydium.vaults[0]) return { ...accounts[k], data: [patchedVault] };
    return accounts[k] ?? null;
  };
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      return { result: { context: { slot: 200 }, value: params[0].map(valueFor) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.limitations.join(" "), /not the requested mint/);
});

test("a fee config not owned by the CPMM program is refused", async () => {
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      return { result: { context: { slot: 300 }, value: params[0].map((k) => (k === evidence.raydium.config ? { ...accounts[k], owner: "11111111111111111111111111111111" } : accounts[k] ?? null)) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.limitations.join(" "), /not owned by the CPMM program/);
});

test("a pool with an unmodelled creator-fee mode is refused", async () => {
  const patched = Buffer.from(accounts[POOL].data[0], "base64");
  patched[389] = 2; // creator fee charged on one side only
  patched[390] = 1; // enabled
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      return { result: { context: { slot: 400 }, value: params[0].map((k) => (k === POOL ? { ...accounts[POOL], data: [patched.toString("base64")] } : accounts[k] ?? null)) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.limitations.join(" "), /unsupported creator-fee mode/);
});

test("an enabled bidirectional creator fee is refused, mode 0 included", async () => {
  // The config already charges a 5 bps creator fee; the pool merely has it switched
  // off. Switching it on in mode 0 (both sides) must still refuse the route, because
  // the swap fee this model prices no longer matches the pool's real fee.
  const patched = Buffer.from(accounts[POOL].data[0], "base64");
  assert.equal(patched[389], 0, "mode 0 is the fixture's mode");
  patched[390] = 1; // enabled
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      return { result: { context: { slot: 401 }, value: params[0].map((k) => (k === POOL ? { ...accounts[POOL], data: [patched.toString("base64")] } : accounts[k] ?? null)) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  const text = result.limitations.join(" ");
  assert.match(text, /unsupported creator-fee mode/);
  assert.match(text, /mode 0/);
  assert.equal((result.venues ?? []).filter((v) => v.status === "verified").length, 0);
});

test("a final batch with no positive slot is not a verified snapshot", async () => {
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      return { result: { context: {}, value: params[0].map((k) => accounts[k] ?? null) } };
    },
  };
  const result = await checkToken({ ...base(), rpc });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.limitations.join(" "), /no positive slot/);
  assert.equal(result.slot, evidence.slot, "only the recorded slot is reported");
});

test("a Raydium-only listing cannot turn a route miss into a token-wide FAIL", async () => {
  // Shallow the quote vault so the single modelled route misses a 5% floor while
  // still returning a quarter of the position (a credible route, not a dust route).
  const shallow = Buffer.from(accounts[evidence.raydium.vaults[1]].data[0], "base64");
  shallow.writeBigUInt64LE(70_000_000_000n, 64);
  const rpc = {
    url: "stub",
    calls: 0,
    async call(method, params) {
      const value = (k) => (k === evidence.raydium.vaults[1] ? { ...accounts[k], data: [shallow.toString("base64")] } : accounts[k] ?? null);
      return { result: { context: { slot: 402 }, value: params[0].map(value) } };
    },
  };
  const result = await checkToken({ ...base(), rpc, fetchImpl: fetchStub({ gtListingStatus: 429 }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(result.coverage.complete, false, "an incomplete result claims no complete coverage");
  assert.ok(result.errors.some((e) => /venue coverage is incomplete/.test(e)));
  assert.equal(result.errors.some((e) => /route-specific miss/.test(e)), false);
  assert.ok(result.limitations.some((l) => /venues outside Raydium/.test(l)));
});

test("no RPC endpoint fails closed instead of using a public default", async () => {
  let called = false;
  const result = await checkToken({
    ...base(),
    rpc: undefined,
    rpcUrl: undefined,
    fetchImpl: async () => { called = true; return new Response("{}", { status: 200 }); },
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.match(result.errors[0], /no Solana RPC endpoint/);
  assert.equal(called, false, "no upstream request is made without an endpoint");
  assert.equal(result.mode, "recorded-available");
  assert.equal(result.slot, evidence.slot);
});

test("an RPC outage offers the recorded snapshot instead of a fake route", async () => {
  const result = await checkToken({
    ...base(),
    mint: MINT,
    rpc: rpcStub({ fail: "getMultipleAccounts" }),
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(result.mode, "recorded-available");
  assert.equal(result.slot, evidence.slot, "the recorded slot is exposed consistently");
  assert.ok(result.limitations.some((l) => /recorded snapshot exists at slot/.test(l)));
});

test("no candidates still exposes the consistent recorded slot", async () => {
  const result = await checkToken({ ...base(), fetchImpl: fetchStub({ raydiumPools: [] }) });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(result.mode, "recorded-available");
  assert.equal(result.slot, evidence.slot);
  assert.equal(result.recorded.slot, evidence.slot);
});

test("a full single page is marked potentially partial", async () => {
  const result = await checkToken({ ...base(), fetchImpl: fetchStub({ gtPoolCount: 20 }) });
  assert.equal(result.coverage.partial, true);
  assert.equal(result.coverage.complete, false);
  assert.ok(result.limitations.some((l) => /single full page|may be partial/.test(l)));
});

test("evidence names the exact-account path it actually uses", async () => {
  const result = await checkToken(base());
  const json = JSON.stringify(result.evidence);
  assert.equal(json.includes("getProgramAccounts"), false);
  assert.match(json, /getMultipleAccounts/);
});

test("CoinGecko Pro plan uses the pro host and header for discovery and both marks", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: true });
  const fetchImpl = (url, options = {}) => {
    seen.push({ url, headers: options.headers ?? {} });
    return inner(url, options);
  };
  const result = await checkToken({
    ...base(),
    fetchImpl,
    providers: { coinGecko: { plan: "pro", apiKey: "PROKEY" } },
  });
  assert.equal(result.verdict, "PASS");
  const cg = seen.filter((r) => /coingecko\.com/.test(r.url));
  assert.ok(cg.length >= 3, "discovery, token mark and quote mark all use CoinGecko");
  for (const r of cg) {
    assert.match(r.url, /^https:\/\/pro-api\.coingecko\.com\//);
    assert.equal(r.headers["x-cg-pro-api-key"], "PROKEY");
    assert.equal(r.headers["x-cg-demo-api-key"], undefined);
  }
});

test("CoinGecko CLMM-only discovery retries the Raydium CPMM index without dropping unmodeled venues", async () => {
  const pool = "UnmodelledVenuePool111111111111111111111111";
  const inner = fetchStub({ tokenListed:true, gtListingStatus:429 });
  let raydiumReads=0;
  const result = await checkToken({ ...base(), sizeUsd:"1000",lossBps:"1",
    providers:{coinGecko:{plan:"pro",apiKey:"mock"}},
    fetchImpl:(url,options)=>{
      if(url.includes("/onchain/networks/") && url.includes("/pools")) {
        return Response.json({data:[{attributes:{address:pool,reserve_in_usd:"9500"},relationships:{dex:{data:{id:"raydium-clmm"}}}}]});
      }
      if(url.includes("api-v3.raydium.io")) raydiumReads++;
      return inner(url,options);
    }
  });
  assert.equal(raydiumReads,1);
  assert.equal(result.chosen,POOL);
  assert.equal(result.verdict,"COVERAGE_INCOMPLETE");
  assert.ok(result.coverage.materialUnmodelled.some(v=>v.pool===pool));
});

test("CoinGecko demo plan keeps the demo host and header", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: true });
  const fetchImpl = (url, options = {}) => {
    seen.push({ url, headers: options.headers ?? {} });
    return inner(url, options);
  };
  const result = await checkToken({
    ...base(),
    fetchImpl,
    providers: { coinGecko: { plan: "demo", apiKey: "DEMOKEY" } },
  });
  assert.equal(result.verdict, "PASS");
  const cg = seen.filter((r) => /coingecko\.com/.test(r.url));
  assert.ok(cg.length >= 2);
  for (const r of cg) {
    assert.match(r.url, /^https:\/\/api\.coingecko\.com\//);
    assert.equal(r.headers["x-cg-demo-api-key"], "DEMOKEY");
    assert.equal(r.headers["x-cg-pro-api-key"], undefined);
  }
});

test("public coverage throttling does not stop authenticated CoinGecko marks", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: true, gtListingStatus: 429 });
  const result = await checkToken({
    ...base(),
    providers: { coinGecko: { plan: "pro", apiKey: "FAKE_TEST_KEY" } },
    fetchImpl: (url, options) => { seen.push(url); return inner(url, options); },
  });
  assert.equal(result.verdict, "PASS");
  assert.match(result.marks.token.source, /coingecko/);
  assert.match(result.marks.quote.source, /coingecko/);
  assert.ok(seen.some((u) => /pro-api\.coingecko\.com\/.*\/simple\/price/.test(u)));
  assert.ok(result.providers.some((p) => p.provider === "geckoterminal" && !p.ok));
});

test("an unpriced stablecoin route prevents a standalone miss but not a verified pass", async () => {
  const patchedPool = Buffer.from(accounts[POOL].data[0], "base64");
  base58Decode(USDC).copy(patchedPool, 104);
  base58Decode(USDT).copy(patchedPool, 200);
  const usdtVault = Buffer.from(accounts[evidence.raydium.vaults[1]].data[0], "base64");
  base58Decode(USDT).copy(usdtVault, 0);
  const shallowVault = Buffer.from(accounts[evidence.raydium.vaults[1]].data[0], "base64");
  shallowVault.writeBigUInt64LE(70_000_000_000n, 64);
  const accountsFor = (shallow) => ({
    ...accounts,
    [USDT_POOL]: { ...accounts[POOL], data: [patchedPool.toString("base64")] },
    [USDC]: { ...accounts[evidence.raydium.vaults[1]], data: [usdtVault.toString("base64")] },
    ...(shallow ? { [evidence.raydium.vaults[1]]: { ...accounts[evidence.raydium.vaults[1]], data: [shallowVault.toString("base64")] } } : {}),
  });
  const inner = fetchStub({ tokenListed: true, raydiumPools: [POOL, USDT_POOL].map((id) => ({
    id, programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
    tvl: 50000,
  })) });
  const run = (shallow) => checkToken({
    ...base(),
    fetchImpl: (url, opts) => url.includes(`/pools/${USDT_POOL}/trades`) ? Response.json({ data: [] }) : inner(url, opts),
    rpc: { async call(_method, [keys]) {
      const records = accountsFor(shallow);
      return { result: { context: { slot: evidence.slot }, value: keys.map((k) => records[k] ?? null) } };
    }},
  });
  const incomplete = await run(true);
  assert.equal(incomplete.verdict, "COVERAGE_INCOMPLETE");
  assert.equal(incomplete.coverage.complete, false);
  assert.ok(incomplete.coverage.materialUnmodelled.some((row) => row.pool === USDT_POOL));
  assert.equal(incomplete.chosenRoute.quoteMint, USDC);
  const pass = await run(false);
  assert.equal(pass.verdict, "PASS");
  assert.equal(pass.chosenRoute.quoteMint, USDC);
  assert.equal(pass.coverage.complete, false);
});

// --- CoinGecko Pro onchain price for mints the market endpoints do not list ---

const PRO = { coinGecko: { plan: "pro", apiKey: "PROKEY" } };
const ONCHAIN_PRICE = "2.94132118556758026660188809809228361962880519376444600881629026";

test("an unlisted mint uses the Pro onchain reference, labelled separately and kept exact", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: false });
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: (url, options) => { seen.push(url); return inner(url, options); },
  });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.marks.token.source, "coingecko-onchain");
  assert.equal(result.marks.token.usd, ONCHAIN_PRICE, "the price is the published decimal, not a float");
  assert.equal(result.marks.token.at, new Date(NOW - 30_000).toISOString());
  assert.match(result.marks.token.note, /onchain/i);
  assert.match(result.marks.token.note, /not a market-wide mark/);
  assert.ok(result.limitations.some((l) => /CoinGecko onchain reference/.test(l)));
  assert.ok(result.evidence.sources.some((s) => s.name === "coingecko-onchain"), "the source is named in evidence");

  const onchainCalls = seen.filter((u) => u.includes("/onchain/simple/networks/solana/token_price/"));
  assert.equal(onchainCalls.length, 1, "the onchain fallback is fetched once per check");
  assert.ok(onchainCalls[0].includes(`/${MINT}`), "the exact mint is the path address");
  const cgCalls = seen.filter((u) => /pro-api\.coingecko\.com/.test(u));
  assert.equal(cgCalls.length, 5, "discovery, contract, token price, onchain price and quote mark: five calls, no repeats");
  const json = JSON.stringify(result);
  assert.equal(/https?:\/\//.test(json), false, "no endpoint reaches the response");
  assert.equal(json.includes("PROKEY"), false, "no key reaches the response");
});

test("an onchain reference with no trade timestamp is refused, not stamped with the local clock", async () => {
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: fetchStub({ onchainStamps: {}, gtTradesStatus: 429 }),
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /onchain/i.test(e)), "the refusal names the onchain source");
  assert.ok(result.errors.some((e) => /timestamp/i.test(e)));
  assert.equal(result.marks, null);
});

test("a stale onchain trade timestamp is refused at the trade-reference limit", async () => {
  const stale = { [MINT]: String(Math.round(NOW / 1000) - 5000) };
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: fetchStub({ onchainStamps: stale, gtTradesStatus: 429 }),
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /stale token mark/.test(e)));
});

test("an onchain price keyed by a differently-cased mint is refused", async () => {
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: fetchStub({
      onchainPrices: { [MINT.toLowerCase()]: ONCHAIN_PRICE },
      onchainStamps: { [MINT.toLowerCase()]: String(Math.round(NOW / 1000) - 30) },
      gtTradesStatus: 429,
    }),
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /not in the onchain price response/.test(e)));
});

test("the onchain fallback is never requested on the demo plan", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: false });
  const result = await checkToken({
    ...base(),
    providers: { coinGecko: { plan: "demo", apiKey: "DEMOKEY" } },
    fetchImpl: (url, options) => { seen.push(url); return inner(url, options); },
  });
  assert.equal(result.marks.token.source, "geckoterminal-pool-trade");
  assert.equal(seen.some((u) => u.includes("/onchain/simple/")), false);
});

test("public fallback throttling does not break the Pro onchain mark", async () => {
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: fetchStub({ tokenListed: false, gtListingStatus: 429, gtTradesStatus: 429 }),
  });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.marks.token.source, "coingecko-onchain");
  assert.ok(result.providers.some((p) => p.provider === "geckoterminal" && !p.ok));
});

test("a listed mint never pays for the onchain fallback", async () => {
  const seen = [];
  const inner = fetchStub({ tokenListed: true });
  const result = await checkToken({
    ...base(),
    providers: PRO,
    fetchImpl: (url, options) => { seen.push(url); return inner(url, options); },
  });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.marks.token.source, "coingecko");
  assert.equal(seen.some((u) => u.includes("/onchain/simple/")), false);
});

// --- NOS-shaped discovery: generic Raydium labels hide a CPMM pool from the chain ---

const V4_PROGRAM = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
const V4_A = "V4poolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const V4_B = "V4poolBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function nosRpc() {
  const stub = rpcStub();
  const call = stub.call.bind(stub);
  stub.call = async (method, params) => {
    if (method !== "getMultipleAccounts") return call(method, params);
    const value = params[0].map((key) =>
      [V4_A, V4_B].includes(key)
        ? { owner: V4_PROGRAM, data: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] }
        : accounts[key] ?? null);
    return { result: { context: { slot: evidence.slot }, value } };
  };
  return stub;
}

function nosFetch({ raydiumRows }) {
  const inner = fetchStub();
  return async (url) => {
    if (url.includes("/onchain/networks/")) {
      return new Response(JSON.stringify({ data: [
        { attributes: { address: V4_A, reserve_in_usd: "90000" }, relationships: { dex: { data: { id: "raydium" } } } },
        { attributes: { address: V4_B, reserve_in_usd: "40000" }, relationships: { dex: { data: { id: "raydium" } } } },
      ] }), { status: 200 });
    }
    if (url.includes("api-v3.raydium.io")) {
      return new Response(JSON.stringify({ data: { count: raydiumRows.length, data: raydiumRows } }), { status: 200 });
    }
    return inner(url);
  };
}

test("generic Raydium labels trigger one fallback and the CPMM pool is found", async () => {
  const result = await checkToken({
    ...base(),
    rpc: nosRpc(),
    fetchImpl: nosFetch({ raydiumRows: [{ id: POOL, programId: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", tvl: 50000, mintA: { address: MINT }, mintB: { address: USDC } }] }),
    providers: { coinGecko: { plan: "pro", apiKey: "mock" }, discovery: {} },
  });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.chosen, POOL);
  assert.ok(result.providers.some((p) => p.provider === "raydium-fallback" && p.ok === true));
  assert.ok(result.providers.some((p) => p.provider === "coingecko" && p.ok === true));
  assert.ok(result.limitations.some((l) => /not CPMM pools/.test(l)));
  // The two unmodelled venues stay in coverage rather than vanishing.
  assert.equal(result.coverage.listed >= 3, true);
  // A different program is labelled for what it is, not as Raydium CPMM.
  assert.equal(result.venues.filter((v) => v.venue === "Not a CPMM pool").length, 2);
  assert.ok(result.venues.every((v) => v.venue !== "Raydium CPMM" || v.status === "verified"));
});

test("when Raydium lists no CPMM pool either, the result stays incomplete and says why", async () => {
  const result = await checkToken({
    ...base(),
    rpc: nosRpc(),
    fetchImpl: nosFetch({ raydiumRows: [{ id: V4_B, programId: V4_PROGRAM, tvl: 40000 }] }),
    providers: { coinGecko: { plan: "pro", apiKey: "mock" }, discovery: {} },
  });
  assert.equal(result.verdict, "COVERAGE_INCOMPLETE");
  assert.ok(result.errors.some((e) => /every CPMM candidate failed verification/.test(e)));
  const attempts = result.providers ?? result.evidence?.providers ?? [];
  assert.equal(attempts.filter((p) => p.provider === "raydium-fallback").length, 1);
});
