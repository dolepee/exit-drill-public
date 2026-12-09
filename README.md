# Exit Drill

**Can you still sell this position inside your limit if liquidity leaves?**

A sell quote tells you what you can get now. Exit Drill shows what you could get after a liquidity
provider withdraws. When the pool supports sizing, it also shows the largest modeled sale that
stays within your loss limit.

This repository holds the decision model and its two proofs: the historical replay, and a same-slot
rescue replayed from raw account bytes. One command, no wallet, no keys, no paid calls.

## Reproduce both proofs

Use Node.js 22.12 or later and npm. The first run needs npm registry access to install the pinned dependency tree. No API keys, wallet or chain calls are needed to replay the saved evidence.

```sh
npm run prove
```

That installs the pinned rescue verifier (`npm ci --prefix tools/rescue`, 151 packages, no scripts),
replays both proofs, and exits non-zero if anything fails to reproduce.

1. **The historical withdrawal.** A confirmed Raydium CPMM withdrawal removed 52.66% of a pool's
   wNEAR reserve at slot 463,054,442. A $20,000 exit returns $19,184 before and $18,584 after at the CoinGecko
   mark, crossing a 5% loss limit; a $10,000 exit survives at $9,576.
2. **The same-slot rescue.** At slot 478,226,107 a 2,379.882902400 wNEAR sale clears a **$6,650 USD**
   floor on Raydium before a stress event ($6,798.41) and misses it after ($6,591.84). A verified
   Meteora minimum of **$6,925.61** rescues the exit, so the verdict is `RESCUED`; without that route
   it is `COVERAGE_INCOMPLETE`, never `FAIL`.

After `npm run prove`, run `npm ci --ignore-scripts` and `npm test` for the full suite. To repeat both proofs without reinstalling those dependencies, run `node scripts/prove.mjs`.

The public app is at [exit-drill.dolepee.com](https://exit-drill.dolepee.com/). To try the recorded scenarios locally, run `node web/stage.mjs` and `python3 -m http.server --bind 127.0.0.1 --directory dist 8754`, then open http://127.0.0.1:8754/. The static preview has no live API and makes no market requests.

## See the workflow

[Historical withdrawal replay](https://exit-drill.dolepee.com/) · [Alternate route replay](https://exit-drill.dolepee.com/rescue/) · [Check your own position](https://exit-drill.dolepee.com/check/)

![The historical replay compares the wNEAR exit before and after a real liquidity withdrawal.](docs/screenshots/replay.jpg)

The historical case compares USDC output with a USD floor at an assumed **1 USDC = $1**.
The two sales are simulations. Only the withdrawal occurred on Solana.

![A later same-slot replay shows the Meteora route clearing the minimum after Raydium liquidity is reduced.](docs/screenshots/rescue.jpg)

## A quote now versus a liquidity stress test

On December 8, 2026, Raydium's [Trade API](https://docs.raydium.io/sdk-api/trade-api) and
Exit Drill both estimated **994.366505 USDC** for the same **3,594.019551 NOS** on the same
Raydium pool. Exit Drill read Solana slot 479016285; the router did not report a slot.
At a shared CoinGecko USDC/USD mark, that was **$994.20** against a **$989.00** user floor.
Raydium's separate 50 bps swap tolerance gave a **$989.23** minimum at that mark.

Exit Drill then held the same slot and marks fixed and modeled **52.66% less active liquidity**,
returning **$991.78**. Both Exit Drill results cleared the floor. The router answered what the
trade might return at quote time; the stress check answered what changes under the entered
liquidity assumption. This was one route, not proof that every position can exit. Nothing
was signed or traded.

## Optional live scenario

The Live check accepts an optional withdrawal percentage. It uses the same verified Raydium CPMM pool, price assumptions, reserves and slot as the current estimate. The percentage is your assumption, not a predicted withdrawal or an LP ownership claim. The hypothetical verdict describes that pool only and does not replace the current verdict. It adds no upstream reads. The sizing result is the largest modeled position in whole cents
from $1 to $500,000 on that single pool, with the stated loss limit. A rounded curve upper
bound is followed by exact checks; if the bounded search cannot prove the result, no maximum
is shown. Reaching the check cap is not a claim about sizes above it.

The Worker also has an optional, explicitly configured NOS/USDC route for one Raydium
concentrated liquidity pool. It verifies reserves and tick data at one Solana slot, and models
a hypothetical reduction in **active liquidity within the verified price interval**. It does
not simulate a named LP exiting, all routes, or sizes that would cross the verified range.
The scoped estimate has no maximum-size recommendation. A missing estimate is not evidence
that a token cannot be sold.

The raw interval replay is in `fixtures/nos-interval` (Solana mainnet slot 478988181).
After `npm ci --ignore-scripts`, `npm test` includes the interval replay and refusal tests.
The replay uses saved account bytes and illustrative USD marks; it does not fetch current
prices or send a transaction.

## USD, not USDC

The floor and every displayed amount in the rescue proof are **USD**, converted from quote-token base
units with the pinned USDC/USD mark (`1.001568427651225062` at that slot). Quote-token units are not
dollars, and printing them as if they were understates the floor by about $10 on a $6,650 check.

## What the model does

- **Constant-product settlement**, integer arithmetic, fee taken on the input side, floor rounding.
  No floating point in the pool, sizing or conversion maths.
- **Reference mark → token amount → proceeds.** Notional converts at the reference price (CoinGecko
  pinned as primary), then prices against pool reserves.
- **Exact boundary solve.** Largest notional whose exit still returns at least `100% - limit`, found by
  bisection over integer micro-dollars.
- **Verdicts.** `PASS`, `FAIL`, `RESCUED`, `COVERAGE_INCOMPLETE`. An unverifiable second route yields
  `COVERAGE_INCOMPLETE` — never `FAIL`, and never a claim that a token cannot be sold.

## How the fee is established, and what is assumed

The pool fee is not taken on trust. Raydium's CPMM config carries `trade_fee_rate = 2500` (0.25%),
`protocol_fee_rate = 120000` (12% of the fee), `fund_fee_rate = 40000` (4%). The current config also
carries `creator_fee_rate = 500` (5 bps); the pool used in these proofs has creator fees disabled, so
none is charged in the replayed maths.
Twelve settled swaps from the same pool reproduce under this model to within **0.043 bps**, both
directions, using each transaction's own pre-balances as reserves. At 20 or 30 bps the mean error is
5 bps; at 25 bps it is 0.04 bps.

**The 25 bps rate for the October withdrawal is an assumption**, supported by those newer samples and
by the current config, not a verified historical fee: the config account at slot 463,054,442 cannot be
read from a public node. 50 bps is carried throughout as a sensitivity, and both are printed.

## Provenance

- Historical replay: withdrawal transaction `3BxRmv…`, slot 463,054,442, reserves from its own
  pre-balances.
- Same-slot rescue: [raw Solana account bytes](fixtures/same-slot-rescue-accounts.json) and the
  [offline Raydium/Meteora verifier](tools/rescue/replay.cjs) are included in this release. The
  proof recalculates the amounts from the saved inputs and tests them against the snapshot.
- Reference figures supplied for the historical replay agree to within **$0.02 per leg**; the residual
  is printed, not hidden.
- Two marks differ materially ($4.146996 CoinGecko vs $4.106984 pool spot). CoinGecko is primary.

## Limits

- Only Raydium constant-product pools are modelled for settlement. The Meteora route is priced by the
  pinned SDK from the snapshot, not by this model's curve.
- The rescue is a same-slot counterfactual, not an executed trade.
- Nothing here connects a wallet, signs, or spends.

## Layout

```
src/cpmm.mjs        constant-product settlement with an input-side fee
src/sizing.mjs      mark → token amount, proceeds, exact boundary solve
src/usd.mjs         quote-token units → USD with a pinned mark
src/verdict.mjs     PASS / FAIL / RESCUED / COVERAGE_INCOMPLETE
fixtures/           both proofs as data, including the pinned account snapshot
scripts/prove.mjs   one command, both proofs
tools/rescue/       the pinned offline verifier for the same-slot route
test/               settlement, sizing, boundary, USD, replay, rescue and verdict tests
```

## Run the website locally

```sh
node web/serve.mjs
```

Open `http://127.0.0.1:8754/` for the historical withdrawal replay and recorded route rescue.
These paths need no key, wallet, or network request to a data provider. In this static mode,
the live checker correctly reports unavailable.

For an optional live CLI check, copy `.env.example` to `.env` and configure your own
credentials. On Node.js 22+ run:

```sh
node --env-file=.env scripts/check.mjs --mint FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF --size 1000 --lossBps 500
```

Keep credentials on the server. Never commit a real `.env` or `.dev.vars` file.

## How CoinGecko API is used

The onchain pools endpoint discovers candidate venues by token mint. The contract and
simple-price endpoints supply timestamped USD reference and quote marks. These marks
convert the dollar position to token units and the modeled stablecoin proceeds back to
USD. When the market endpoints do not list a mint, the Pro onchain simple-price endpoint
supplies a timestamped pool reference, labelled separately as an onchain mark rather than
a market-wide price. GeckoTerminal pool trades are the keyless fallback, also labelled as
pool-trade references. The recorded October replay uses a fixed CoinGecko reference candle.
Price data by [CoinGecko](https://www.coingecko.com/en/api/); onchain marks by
[CoinGecko Onchain](https://docs.coingecko.com/reference/onchain-simple-price).

If the onchain reference omits a usable trade timestamp, an authenticated CoinGecko pool trade can supply both the price and timestamp from the same swap, on an independently verified pair. Missing, anomalous, or stale trades do not provide a current dollar estimate.

## How Solana is used

The historical replay uses the confirmed withdrawal and its pre/post token balances.
The live checker verifies candidate pool state, vault amounts and fee config on Solana
mainnet. A final batched `getMultipleAccounts` read pins the four related accounts to
one slot per pool. Exit Drill models a possible exit; it does not sign or send swaps.

## Live token check

`src/live/` answers the question for a real token, right now: given a mint, a USD size and a
loss limit, can this position be sold on a verified single route inside that limit?

```sh
node scripts/check.mjs --mint <base58> --size 1000 --lossBps 500          # human readable
node scripts/check.mjs --mint <base58> --size 1000 --lossBps 500 --json   # contract shape
```

Exit code `0` when the position clears the floor (`PASS`), `1` for `FAIL` or `COVERAGE_INCOMPLETE`,
`2` for a usage error. Nothing signs, nothing connects a wallet, and no key is read from the client.

### Deployment configuration

The check never falls back to a public RPC and never invents a key. The host supplies these:

- `SOLANA_RPC_URL` — an explicit endpoint (a dedicated free app such as Helius or Alchemy, not a
  shared public node; `getProgramAccounts` is not used and is not required).
- `COINGECKO_PLAN` — `demo` (default) or `pro`.
- `COINGECKO_API_KEY` — the matching key. Demo calls go to `api.coingecko.com` with
  `x-cg-demo-api-key`; Pro calls go to `pro-api.coingecko.com` with `x-cg-pro-api-key`. The same plan
  is used for discovery and for the token and quote marks.

Without a configured endpoint the handler fails closed with `COVERAGE_INCOMPLETE` and names the
missing setting; a recorded snapshot, when the site supplies its staged replay metadata, is still
reported with its own slot.

### GET /api/check

Same-origin, no secrets. `mint` is a base58 Solana mint, `size` a decimal USD amount, `lossBps` an
integer `0..10000`.

```
GET /api/check?mint=<base58>&size=1000&lossBps=500
```

```json
{
  "ok": true,
  "verdict": "PASS | FAIL | COVERAGE_INCOMPLETE",
  "request": { "mint": "…", "sizeUsd": "1000", "lossBps": "500", "quote": "USDC|USDT" },
  "slot": 478226107,
  "marks": {
    "token": { "usd": "2.9413211855…", "at": "2026-12-06T15:50:00Z", "source": "coingecko", "ageSeconds": 12, "id": null },
    "quote": { "usd": "1.0015684276…", "at": "2026-12-06T15:50:00Z", "source": "coingecko", "ageSeconds": 12 }
  },
  "amount": { "tokensRaw": "339983271771", "tokens": "339.983271771", "usd": "1000.00" },
  "floor": { "lossBps": 500, "usd": "950.00" },
  "venues": [
    {
      "venue": "Raydium CPMM",
      "pool": "…",
      "status": "verified | unsupported",
      "reason": null,
      "feeBps": 25,
      "reserves": { "tokenRaw": "…", "quoteRaw": "…" },
      "modeledProceeds": { "quoteRaw": "…", "usd": "995.24" },
      "clearsFloor": true
    }
  ],
  "chosen": "…",
  "evidence": { "rpc": "…", "calls": 4, "sources": [ { "name": "coingecko", "detail": "…", "at": "…" } ] },
  "limitations": ["stress unavailable: …", "one snapshot only: …"],
  "errors": []
}
```

`COVERAGE_INCOMPLETE` is a first-class answer: a missing mark, a stale mark, an unlisted mint, an
upstream rate limit, a disabled pool or an unreadable route all return it with the reason in `errors`.
The handler never converts an unverified input into `PASS` or `FAIL`.

### What it checks, and what it refuses to claim

- **Exact mint match, both quote tokens.** USDC and USDT, each with its own USD mark and decimals.
  Only enabled legacy-SPL Raydium CPMM pools are modelled; reserves come from the pool's vaults with
  accrued protocol, fund and creator fees deducted, and the fee from the pool's own config account.
- **Every account is verified at one slot.** The first read only locates the pool's two vaults and
  fee config; the final read asks for `[pool, vault0, vault1, config]` in one `getMultipleAccounts`
  call, so state, both reserves and the fee config share a single `context.slot`. The final pool is
  re-decoded and its pointers revalidated, the config must be owned by the CPMM program, and the
  requested mint must be exactly the non-quote side on chain. Pools with an unmodelled creator-fee
  mode are refused. Anything else is `unsupported`.
- **Marks carry the timestamp they were published or traded.** CoinGecko first; when a Pro key is
  configured and the mint is unlisted, CoinGecko's onchain price for that contract address, labelled
  as an onchain reference; otherwise a GeckoTerminal pool-trade reference. Trade references are fresh
  within 15 minutes (market marks: 5). A mark with no timestamp is never treated as fresh, and a
  differently-cased mint key is refused.
- **Coverage decides between `FAIL` and `COVERAGE_INCOMPLETE`.** GeckoTerminal lists venues it has indexed
  for the mint, and a candidate listing counts as venue evidence too. A single full page from a
  paginated listing is marked potentially partial. If a venue holding at least 1% of the position is
  not modelled, coverage may be partial, or the best verified route returns less than a quarter of
  the position, the answer is `COVERAGE_INCOMPLETE` — never a token-wide `FAIL`, because a partial
  scan is not a market.
- **No invented withdrawal.** The optional liquidity shock is hypothetical and explicitly labeled.
  Without verified pool state and support for the entered size, no stress estimate is shown.
- **Nothing leaks.** Errors are scrubbed of endpoints and key material, and the evidence block names
  the provider (`solana-mainnet`) rather than the configured URL. A regression test asserts that no
  credential or URL reaches the JSON.
