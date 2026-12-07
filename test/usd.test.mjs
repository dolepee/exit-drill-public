import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { quoteToUsdRaw, parseUsd, usdText } from "../src/usd.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const proof = JSON.parse(readFileSync(join(here, "..", "fixtures", "same-slot-rescue-accounts.json"), "utf8")).proof;

test("the floor is parsed as USD, not quote-token units", () => {
  assert.equal(parseUsd(proof.lossFloorUsd), 6_650_000_000n);
});

test("quote-token base units convert to the displayed USD figures", () => {
  assert.equal(usdText(quoteToUsdRaw(BigInt(proof.raydiumBaselineRaw), proof.quoteTokenUsd)), "6798.41");
  assert.equal(usdText(quoteToUsdRaw(BigInt(proof.raydiumStressedRaw), proof.quoteTokenUsd)), "6591.84");
  assert.equal(usdText(quoteToUsdRaw(BigInt(proof.meteoraMinimumRaw), proof.quoteTokenUsd)), "6925.61");
});

test("a one-to-one mark leaves base units unchanged", () => {
  assert.equal(quoteToUsdRaw(1_000_000n, "1.0"), 1_000_000n);
});

test("the stressed Raydium exit is below the floor and the Meteora minimum is above it", () => {
  const floor = parseUsd(proof.lossFloorUsd);
  assert.ok(quoteToUsdRaw(BigInt(proof.raydiumStressedRaw), proof.quoteTokenUsd) < floor);
  assert.ok(quoteToUsdRaw(BigInt(proof.meteoraMinimumRaw), proof.quoteTokenUsd) >= floor);
});
