# One-pool withdrawal stress, offline

`src/stress/withdrawal.mjs` is a standalone module. It imports nothing from `src/live/` or `src/api/`,
performs no fetch, and leaves every shared live-check file untouched. Its only inputs are decoded
account bytes and integers.

## Which path ships

**A user-selected share on freshly verified reserves.** It is the simpler independent baseline, it
needs no new evidence, and it cannot be accused of inventing a withdrawal. The measured share is used
for exactly one thing: the recorded same-pool scenario, where it is evidenced by a confirmed
withdrawal whose two vaults fell by the same fraction.

**A largest-LP share does not ship.** The saved snapshot contains the pool's LP mint address but no LP
supply and no LP token accounts, so no holder fraction can be evidenced offline. The function exists
and refuses by default; when evidence is supplied it returns `hypothetical: true` and says in as many
words that a balance is not control, not redeemability, and not an intention to exit.

## Interface

```js
netReserves({ poolStateBase64, vaultBase64s, configBase64 })
// → { feeHundredthsBps, reserves: [bigint, bigint] }  vault balance minus pending fees

measuredShare(before, after)
// → { ok, share: {num, den}, remainingPerMillion }    exact reduced fraction removed

shareIsProportional([[before, after], [before, after]])
// → { ok } | { ok: false, reason: "NOT_A_PROPORTIONAL_WITHDRAWAL" }

lpShareFromAccounts({ poolLpMint, lpMint, supply, accounts })
// → { ok: false, reason } | { ok: true, hypothetical: true, share, sharePerMillion }

userShare(bps)            // 1..9999 → { ok, share }
stressScenario({ reserves, amountIn, feeHundredthsBps, share })
// → { before: {out}, after: {out}, delta }
```

Refusal reasons are stable strings: `LP_MINT_MISSING`, `LP_MINT_MISMATCH`, `LP_SUPPLY_MISSING`,
`LP_SUPPLY_EMPTY`, `LP_ACCOUNTS_MISSING`, `LP_ACCOUNT_MINT_MISMATCH`,
`LP_ACCOUNT_NOT_TOKEN_PROGRAM`, `LP_ACCOUNT_AMOUNT_INVALID`, `LP_ACCOUNTS_EXCEED_SUPPLY`.

## What is proven offline

`fixtures/stress-scenarios.json` pins the same-pool scenario: the December snapshot at slot 478226107,
stressed with the 52.663% measured on the same pool at slot 463054442. The test decodes the saved pool,
vault and config bytes, subtracts pending fees, applies the share and reproduces both saved outputs
exactly — 6,787,767,861 before and 6,581,514,516 after. No network, no provider, no key.

## What a live version would need

At one slot, in the same batch: the pool account (to confirm its `lpMint` still matches), `getTokenSupply`
on that LP mint, and `getTokenLargestAccounts` on it. Then: LP mint identity against the pool state,
every account's mint and owning token program, the sum not exceeding supply, and the slot identical
across all three reads. Without the supply read the fraction is meaningless; without the same-slot
check the fraction and the reserves describe different moments.
