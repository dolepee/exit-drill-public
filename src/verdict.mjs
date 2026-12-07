// Verdicts are a decision, not a dashboard: each one carries the number that produced it.
// All amounts are USD micro-dollars (6 dp). Quote-token units are converted with a pinned mark
// before they reach this module, so "clears the floor" compares dollars with dollars.

export const VERDICT = {
  PASS: "PASS",
  FAIL: "FAIL",
  RESCUED: "RESCUED",
  COVERAGE_INCOMPLETE: "COVERAGE_INCOMPLETE",
};

/**
 * @param {object} input
 * @param {object} input.primary    { venue, usdRaw }
 * @param {object|null} input.alternate { venue, usdRaw, verified }
 * @param {bigint} input.floorRaw   the loss-limit floor, in USD micro-dollars
 */
export function decideExit({ primary, alternate, floorRaw }) {
  if (!primary) throw new Error("primary venue is required");
  const shortfall = floorRaw > primary.usdRaw ? floorRaw - primary.usdRaw : 0n;

  if (primary.usdRaw >= floorRaw) {
    return {
      verdict: VERDICT.PASS,
      reason: "primary venue clears the floor in this scenario",
      primary,
      alternate: null,
      shortfall: 0n,
    };
  }

  if (!alternate) {
    return {
      verdict: VERDICT.COVERAGE_INCOMPLETE,
      reason: "primary venue misses the floor and no second route was available to check",
      primary,
      alternate: null,
      shortfall,
    };
  }

  if (!alternate.verified) {
    return {
      verdict: VERDICT.COVERAGE_INCOMPLETE,
      reason: "a second route exists but its reserves could not be verified",
      primary,
      alternate,
      shortfall,
    };
  }

  if (alternate.usdRaw >= floorRaw) {
    return {
      verdict: VERDICT.RESCUED,
      reason: "primary venue misses the floor; a verified second route clears it",
      primary,
      alternate,
      shortfall,
    };
  }

  return {
    verdict: VERDICT.FAIL,
    reason: "neither the primary venue nor a verified second route clears the floor",
    primary,
    alternate,
    shortfall,
  };
}
