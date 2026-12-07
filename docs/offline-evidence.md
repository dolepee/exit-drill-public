# Offline evidence improvements

Scope: fixtures and the recorded pages only. No provider calls, no live-path change, no deploy.

## What changed

- **Pinned decimals carry a provenance record.** `referencePriceUsd` and `quoteTokenUsd` in
  `fixtures/same-slot-rescue-accounts.json` were pinned on 2026-12-06 without an endpoint, field name or
  capture time. They are now marked `status: "unavailable"` with that reason, rather than left to look
  cited. If a later capture records the endpoint and field, the record becomes `status: "evidenced"`
  and must name endpoint, field and time; the test enforces both shapes.
- **The 50 bps case is pinned in the fixture.** `feeSensitivity` carries the model's 50 bps output for
  both marks and both reserve states: primary mark $19,137.44 before / $18,540.30 after; pool spot
  $19,318.44 / $18,710.13. The tests recompute them from `positionCheck`, so the fixture cannot drift
  from the model silently.
- **The withdrawal is shown to be proportional.** `withdrawalProportionality` records that both vaults
  fell by the same share (47.34% remaining, 52.66% removed). A swap moves the two sides in opposite
  directions, so this is the evidence that the event was an LP burn and not a trade.
- **Both venues are shown before the stress.** The rescue page now prints Meteora's pre-stress expected
  output ($6,960.41) beside its minimum ($6,925.61), and labels the alternate as unaffected by the
  Raydium-only shock, with the Raydium figures marked as modelled settlement. The shock scope and the
  "alternate unaffected" claim are fixture fields the page asserts at render time.

## The strongest one-pool stress upgrade we can test from saved evidence

**A measured-share stress with a proportionality guard.** Take the last confirmed withdrawal on the
same pool, express it as a share of both vaults, and apply it only when both sides moved by that same
share — which is what an LP burn does and what a swap does not. That is how the 52.66% figure earns its
place: it is measured, it is proportional, and the test for proportionality is what stops it being
reused on a pool where the reserves moved for a different reason.

What would disprove it, in order of strength:

1. the two vault ratios differ at the withdrawal slot (then it was not an LP burn, and the share must
   not be used as a withdrawal);
2. the pool's LP supply did not fall by the same share (needs one `getTokenSupply` read on the captured
   LP mint `ABuX9ddQpXps92PyMxeuWimTeeCyL4WD176P9AZhpxm2`; not possible offline, so untested today);
3. the pool's fee config or creator-fee mode changed between the withdrawal and the check (the current
   config shows creator fees disabled; a change invalidates the replayed fee);
4. the pool's reserves drifted materially from the captured snapshot, in which case the measured share
   describes a pool that no longer exists.

## Deliberately out of scope

- No live shock on `/check/`: the current-state answer stays current-state until a shock is grounded in
  the pool's own accounts.
- No multi-venue routing or CLMM/DLMM modelling. Approximating a concentrated pool as constant product
  would produce confident wrong numbers, which is worse than `COVERAGE_INCOMPLETE`.
