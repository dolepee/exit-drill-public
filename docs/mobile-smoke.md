# Signed-out mobile smoke checklist

For the private stage only. No keys, no wallet, no console. Ten minutes on a phone, signed out.

## Preconditions
- [ ] Fresh browser profile or private tab. Not signed in to Cloudflare, GitHub or CoinGecko.
- [ ] Mobile data or a different network than the build machine.
- [ ] Note the deployed commit SHA and the UTC time before the first tap.

## 1. Landing and replays (must work when nothing else does)
- [ ] `/` loads over HTTPS, no certificate warning, no mixed content.
- [ ] Tap through to the historical replay; the withdrawal figures match the canonical proof output: 52.66%, **$19,184.13 to $18,584.12** at the CoinGecko mark, floor $19,000. (The package also quotes the reference model at $19,184.14 / $18,584.14; the two cents are rounding in the reference, and the proof command prints the residual rather than hiding it.)
- [ ] Tap through to the rescue replay; $6,798.41 before stress, $6,591.84 after, $6,925.61 verified route, verdict RESCUED.
- [ ] **Airplane mode, already-open page:** a replay that is already open keeps its rendered content when the network drops. Check it does not blank or reload itself.
- [ ] **Airplane mode, cold visit or reload:** there is no service worker, so a cold visit or a reload offline is expected to fail. Confirm it fails with a readable browser error, not a half-rendered page. Do not record a cold offline pass — there is nothing to pass.
- [ ] Footer attribution is readable without zooming: CoinGecko and GeckoTerminal.

## 2. Live check, normal path
- [ ] `/check` loads with the form visible and the result area empty.
- [ ] Enter mint `FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF`, size `1000`, loss `5%`, submit.
- [ ] Within 18 s: verdict PASS, floor $950.00, modelled proceeds shown, slot displayed.
- [ ] The price-source line names where the mark came from, and every figure carries its attribution.
- [ ] Rotate to landscape and back; nothing is clipped, the verdict stays readable.

## 3. Refusal paths (the honest states)
- [ ] A very large size (e.g. `400000`) returns COVERAGE_INCOMPLETE or a route result, never a fabricated PASS.
- [ ] An unknown mint returns COVERAGE_INCOMPLETE with a reason, not a crash or a spinner forever.
- [ ] On a throttled connection the request settles inside 18 s with either a verdict or a readable refusal.
- [ ] When the daily cap is spent: the page says **"Daily live-check allowance used"**, gives the 00:00 UTC reset with the remaining wait, links both recorded replays, and both replays open. It must not read as a generic outage.

## 4. Hygiene
- [ ] No RPC URL, key, provider header or raw upstream error appears anywhere on screen.
- [ ] No console error that a user would experience as a broken UI.
- [ ] Screenshots for the record; none show a credential or an internal URL.
- [ ] Record: pass/fail per line, the slot shown, and the exact commit. Anything else is a defect note, not a pass.
