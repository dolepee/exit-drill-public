#!/usr/bin/env node
// CLI: node scripts/check.mjs --mint <base58> --size 20000 --lossBps 500
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { checkToken } from "../src/live/check.mjs";
import { recordedPoolsFrom } from "../src/live/recorded.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (!token.startsWith("--")) continue;
  const key = token.slice(2);
  const next = argv[i + 1];
  if (next === undefined || next.startsWith("--")) { args[key] = true; continue; }
  args[key] = next;
  i += 1;
}

if (!args.mint || !args.size || !args.lossBps) {
  console.error("usage: node scripts/check.mjs --mint <base58> --size <usd> --lossBps <0..10000> [--json]");
  process.exit(2);
}

let recorded = null;
try {
  const snapshot = JSON.parse(readFileSync(join(here, "..", "fixtures", "same-slot-rescue-accounts.json"), "utf8"));
  recorded = { rows: recordedPoolsFrom(snapshot) };
} catch {
  recorded = null;
}

const result = await checkToken({
  mint: args.mint,
  sizeUsd: args.size,
  lossBps: args.lossBps,
  rpcUrl: process.env.SOLANA_RPC_URL,
  providers: {
    coinGecko: { plan: process.env.COINGECKO_PLAN ?? "demo", apiKey: process.env.COINGECKO_API_KEY },
  },
  recorded,
});
if (args.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`${result.verdict}  ${result.request.mint}`);
  if (result.marks?.token) console.log(`  marks      token $${result.marks.token.usd} (${result.marks.token.ageSeconds}s, ${result.marks.token.source})`);
  for (const q of result.marks?.quotes ?? []) console.log(`  mark       ${q.quoteMint.slice(0, 6)}… $${q.usd} (${q.ageSeconds}s, ${q.source})`);
  if (result.amount) console.log(`  position   $${result.amount.usd} = ${result.amount.tokens} tokens, floor $${result.floor.usd}`);
  if (result.slot) console.log(`  slot       ${result.slot}`);
  const venues = result.venues ?? [];
  for (const v of venues.filter((x) => x.status === "verified")) {
    console.log(`  verified   ${v.pool}  ${v.quoteMint ? v.quoteMint.slice(0, 6) + "… " : ""}fee ${v.feeBps} bps  modeled $${v.modeledProceeds.usd}`);
  }
  const others = venues.filter((x) => x.status !== "verified");
  if (others.length) console.log(`  ${String(others.length).padStart(3)} other CPMM pool(s) not usable as a verified route`);
  for (const c of result.coverage?.materialUnmodelled ?? []) {
    console.log(`  unmodelled ${c.dex ?? "venue"} ${c.pool} (~$${c.reserveUsd.toLocaleString("en-US")})`);
  }
  for (const note of result.limitations ?? []) console.log(`  limit      ${note}`);
  for (const err of result.errors ?? []) console.log(`  error      ${err}`);
}
process.exit(result.ok ? 0 : 1);
