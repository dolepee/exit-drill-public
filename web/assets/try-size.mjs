// "Try this size": apply the modelled maximum already in hand, with no new read.
//
// The bound is only offered when the solver returned MODELED at one-cent precision.
// A capped, unavailable or missing bound is refused here — the UI says why instead of
// presenting a cap as a safe maximum.

// Strict: null, "", " " and non-numeric strings are absent, not zero.
const amountOf = (value) => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const money = (number) => "$" + number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function tryThisSize(result, { after = false } = {}) {
  const bound = after ? result?.scenario?.positionLimit : result?.positionLimit;
  if (!bound || typeof bound !== "object") {
    return { ok: false, reason: "NO_BOUND", message: "No modelled maximum is available for this result." };
  }
  switch (bound.status) {
    case "MODELED":
      break;
    case "CHECK_LIMIT_REACHED":
      return { ok: false, reason: "CAPPED", message: "The maximum is capped at the check limit, so it is not a safe maximum." };
    case "NO_SIZE_IN_RANGE":
      return { ok: false, reason: "NO_SIZE", message: "No size between $1 and $500,000 clears the limit here." };
    case "UNAVAILABLE":
      return { ok: false, reason: "UNVERIFIED", message: "The maximum could not be verified, so it is not shown as a safe size." };
    default:
      return { ok: false, reason: "NO_BOUND", message: "No modelled maximum is available for this result." };
  }
  const sizeValue = amountOf(bound.usd);
  const proceedsValue = amountOf(bound.proceedsUsd);
  const floorValue = amountOf(bound.floorUsd);
  // A size below $1 is not a position the product models, and a blank field is not zero.
  if (sizeValue === null || sizeValue < 1 || proceedsValue === null || floorValue === null) {
    return { ok: false, reason: "INCOMPLETE", message: "The maximum is missing a size, proceeds or floor, so it is not shown." };
  }
  const size = money(sizeValue);
  const proceeds = money(proceedsValue);
  const floor = money(floorValue);
  const originalValue = amountOf(result?.amount?.usd);
  const boundary = proceeds === floor;
  if (proceedsValue < floorValue) {
    return { ok: false, reason: "INCONSISTENT", message: "The stated proceeds fall below the stated floor, so the size is not offered." };
  }
  return {
    ok: true,
    sizeUsd: bound.usd,
    proceedsUsd: bound.proceedsUsd,
    floorUsd: bound.floorUsd,
    size,
    proceeds,
    floor,
    after,
    sizeValue, proceedsValue, floorValue,
    original: originalValue === null ? null : money(originalValue),
    summary: `${after ? "After the withdrawal" : "At current reserves"}, ${size} models ${proceeds} of proceeds against a ${floor} floor.`,
    note: "Same pool, slot, marks and fee as the result above. Nothing new was read."
      + (originalValue === null ? "" : ` The card above was computed at ${money(originalValue)}.`)
      + (boundary ? " Proceeds and floor both round to the same cent, so the pass is less than a cent wide." : ""),
  };
}
