#!/usr/bin/env node
// One command, both proofs. Fixtures and the pinned evidence snapshot only:
// no network beyond installing the rescue verifier's pinned dependencies,
// no wallet, no keys, no paid calls.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { formatUnits, formatUnitsRounded } from "../src/decimal.mjs";
import { quoteToUsdRaw, parseUsd, usdText } from "../src/usd.mjs";
import { positionCheck, maxNotionalRaw } from "../src/sizing.mjs";
import { decideExit } from "../src/verdict.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const fixture = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));

const usd = (raw) => formatUnitsRounded(BigInt(raw), 6, 2);
const TOLERANCE_RAW = 50_000n; // $0.05

let failures = 0;
function compare(label, actual, expected, tolerance = TOLERANCE_RAW) {
  const delta = actual - expected;
  const abs = delta < 0n ? -delta : delta;
  const ok = abs <= tolerance;
  if (!ok) failures += 1;
  return { label, actual, expected, delta, ok };
}

// ---- Proof 1: the historical withdrawal, replayed -------------------------
const h = fixture("fixtures", "historical-replay.json");
console.log(`\nPROOF 1 — ${h.title}`);
console.log(`  withdrawal ${h.withdrawal.signature.slice(0, 20)}… slot ${h.withdrawal.slot}, ${h.withdrawal.instruction}, error ${h.withdrawal.error}`);
console.log(`  reserves before ${usd(h.reserves.before.quoteRaw)} USDC / after ${usd(h.reserves.after.quoteRaw)} USDC`);
console.log(`  limit: exit must return at least ${(10000 - h.limitBps) / 100}% of the position`);
console.log(`  fee: ${h.feeBps.historical} bps is an ASSUMED rate — supported by later settlements on the same`);
console.log(`       pool, not verified for slot ${h.withdrawal.slot}. ${h.feeBps.sensitivity} bps carried as sensitivity.\n`);
console.log("  mark           fee   state   size      proceeds   floor      verdict   loss");
for (const [name, mark] of [["CoinGecko mark", h.marks.primary.price], ["pool spot", h.marks.poolSpot.price]]) {
  for (const feeBps of [h.feeBps.historical, h.feeBps.sensitivity]) {
    for (const [state, reserves] of [["before", h.reserves.before], ["after", h.reserves.after]]) {
      for (const size of h.sizes) {
        const r = positionCheck({
          notionalRawUsd: BigInt(size),
          mark,
          reserveToken: BigInt(reserves.tokenRaw),
          reserveUsd: BigInt(reserves.quoteRaw),
          feeBps: BigInt(feeBps),
          limitBps: h.limitBps,
        });
        console.log(
          `  ${name.padEnd(14)} ${String(feeBps).padStart(3)}b  ${state.padEnd(6)}  ${usd(r.notionalRawUsd).padStart(9)}  ${usd(r.proceeds).padStart(10)}  ${usd(r.floor).padStart(9)}  ${(r.passes ? "pass" : "FAIL").padEnd(8)}  ${(r.lossBps / 100).toFixed(2)}%`,
        );
      }
    }
  }
}

console.log("\n  largest position that still exits inside the limit (25 bps assumed):");
for (const [name, mark] of [["CoinGecko mark", h.marks.primary.price], ["pool spot", h.marks.poolSpot.price]]) {
  for (const [state, reserves] of [["before", h.reserves.before], ["after", h.reserves.after]]) {
    const max = maxNotionalRaw({
      mark,
      reserveToken: BigInt(reserves.tokenRaw),
      reserveUsd: BigInt(reserves.quoteRaw),
      feeBps: BigInt(h.feeBps.historical),
      limitBps: h.limitBps,
    });
    console.log(`    ${name.padEnd(14)} ${state.padEnd(6)} ${usd(max)} USD`);
  }
}

console.log("\n  agreement with the supplied reference figures (tolerance $0.05):");
for (const [key, expected] of [["primaryMark", h.reference.primaryMark], ["poolSpot", h.reference.poolSpot]]) {
  const mark = key === "primaryMark" ? h.marks.primary.price : h.marks.poolSpot.price;
  for (const [state, reserves] of [["before", h.reserves.before], ["after", h.reserves.after]]) {
    const r = positionCheck({
      notionalRawUsd: 20_000_000_000n,
      mark,
      reserveToken: BigInt(reserves.tokenRaw),
      reserveUsd: BigInt(reserves.quoteRaw),
      feeBps: BigInt(expected.feeBps),
      limitBps: h.limitBps,
    });
    const target = BigInt(state === "before" ? expected.beforeRaw : expected.afterRaw);
    const c = compare(`${key}/${state}`, r.proceeds, target);
    const deltaUsd = Number(c.delta) / 1e6;
    console.log(`    ${c.ok ? "ok  " : "FAIL"} ${c.label.padEnd(18)} actual ${usd(c.actual)}  reference ${usd(c.expected)}  delta ${deltaUsd >= 0 ? "+" : ""}${deltaUsd.toFixed(4)}`);
  }
}

// ---- Proof 2: same-slot rescue, replayed from raw accounts ---------------
const e = fixture("fixtures", "same-slot-rescue-accounts.json");
const p = e.proof;
const floorUsd = parseUsd(p.lossFloorUsd);
const raydiumBeforeUsd = quoteToUsdRaw(BigInt(p.raydiumBaselineRaw), p.quoteTokenUsd);
const raydiumStressedUsd = quoteToUsdRaw(BigInt(p.raydiumStressedRaw), p.quoteTokenUsd);
const meteoraMinUsd = quoteToUsdRaw(BigInt(p.meteoraMinimumRaw), p.quoteTokenUsd);

console.log(`\nPROOF 2 — a verified second route rescues an exit the primary pool cannot carry`);
console.log(`  slot ${e.slot}, sale ${formatUnits(BigInt(p.inputRaw), 9, 9)} wNEAR, floor ${usdText(floorUsd)} USD`);
console.log(`  quote token pinned at ${Number(p.quoteTokenUsd).toFixed(8)} USD — displayed amounts are USD, not USDC`);

const usdc = (raw) => `${formatUnitsRounded(BigInt(raw), 6, 2)} USDC`;
const line = (label, raw, usdValue) =>
  `  ok   ${label}: ${raw} base units = ${usdc(raw)} = ${usdText(usdValue)} USD`;

let verifier = null;
const replay = spawnSync(process.execPath, [join(root, "tools", "rescue", "replay.cjs")], { encoding: "utf8", timeout: 120_000 });
if (replay.status !== 0) {
  failures += 1;
  console.log(`  rescue verifier FAILED\n${replay.stderr || replay.stdout}`);
} else {
  const pick = (label) => {
    const m = replay.stdout.match(new RegExp(`${label}:\\s*'(\\d+)'`));
    if (!m) throw new Error(`verifier output missing ${label}`);
    return BigInt(m[1]);
  };
  verifier = {
    raydiumBeforeRaw: pick("raydiumBeforeRaw"),
    raydiumStressedRaw: pick("raydiumStressedRaw"),
    meteoraOut: pick("out"),
    meteoraMin: pick("min"),
  };
  const checks = [
    ["Raydium baseline replayed from raw accounts", verifier.raydiumBeforeRaw, BigInt(p.raydiumBaselineRaw), raydiumBeforeUsd],
    ["Raydium stressed replayed from raw accounts", verifier.raydiumStressedRaw, BigInt(p.raydiumStressedRaw), raydiumStressedUsd],
    ["Meteora quoted output replayed from raw accounts", verifier.meteoraOut, BigInt(p.meteoraExpectedRaw), quoteToUsdRaw(verifier.meteoraOut, p.quoteTokenUsd)],
    ["Meteora minimum replayed from raw accounts", verifier.meteoraMin, BigInt(p.meteoraMinimumRaw), meteoraMinUsd],
  ];
  for (const [label, actual, expected, usdValue] of checks) {
    if (actual !== expected) failures += 1;
    console.log(line(label, actual, usdValue));
  }
  console.log(`       floor ${usdText(floorUsd)} USD; Raydium before stress ${usdText(raydiumBeforeUsd)} USD, after stress ${usdText(raydiumStressedUsd)} USD`);
}

const rescue = decideExit({
  primary: { venue: "Raydium", usdRaw: raydiumStressedUsd },
  alternate: { venue: "Meteora", usdRaw: meteoraMinUsd, verified: true },
  floorRaw: floorUsd,
});
const withoutAlternate = decideExit({
  primary: { venue: "Raydium", usdRaw: raydiumStressedUsd },
  alternate: null,
  floorRaw: floorUsd,
});

console.log(`  with the verified route:   ${rescue.verdict} — ${rescue.reason} (shortfall ${usdText(rescue.shortfall)} USD)`);
console.log(`  without it:                ${withoutAlternate.verdict} — ${withoutAlternate.reason}`);
if (rescue.verdict !== "RESCUED" || withoutAlternate.verdict !== "COVERAGE_INCOMPLETE") failures += 1;

console.log(`\n${failures === 0 ? "Both proofs reproduce." : `${failures} check(s) failed.`}\n`);
process.exit(failures === 0 ? 0 : 1);
