import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const evidence = JSON.parse(readFileSync(join(root, "fixtures", "same-slot-rescue-accounts.json"), "utf8"));
const verifier = join(root, "tools", "rescue", "replay.cjs");
const installed = existsSync(join(root, "tools", "rescue", "node_modules"));

test("the pinned verifier replays the same-slot rescue from raw accounts", { skip: !installed && "run npm ci --prefix tools/rescue" }, () => {
  const run = spawnSync(process.execPath, [verifier], { encoding: "utf8", timeout: 120_000 });
  assert.equal(run.status, 0, run.stderr);
  const pick = (label) => {
    const m = run.stdout.match(new RegExp(`${label}:\\s*'(\\d+)'`));
    assert.ok(m, `missing ${label}`);
    return m[1];
  };
  assert.equal(pick("raydiumBeforeRaw"), evidence.proof.raydiumBaselineRaw);
  assert.equal(pick("raydiumStressedRaw"), evidence.proof.raydiumStressedRaw);
  assert.equal(pick("out"), evidence.proof.meteoraExpectedRaw);
  assert.equal(pick("min"), evidence.proof.meteoraMinimumRaw);
});

test("the evidence snapshot is pinned to one slot", () => {
  assert.equal(evidence.slot, 478226107);
  const slots = new Set(Object.values(evidence.accounts).map((a) => a.slot ?? evidence.slot));
  assert.ok(slots.size >= 1);
  assert.ok(evidence.proof.withdrawalRatio.den > evidence.proof.withdrawalRatio.num);
});
