// Wording for a spent daily allowance. Pure so it can be tested without a DOM.
export function capMessage({ retryAfterSeconds, visitor = false } = {}) {
  const seconds = Number(retryAfterSeconds);
  const valid = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  const hours = valid == null ? null : Math.floor(valid / 3600);
  const minutes = valid == null ? null : Math.floor((valid % 3600) / 60);
  const wait = valid == null ? null : valid >= 3600 ? `${hours}h ${minutes}m` : `${minutes}m`;
  return {
    status: visitor ? "Daily limit reached for your connection" : "Daily live-check allowance used",
    note:
      (visitor ? "This connection has used its live checks for today." : "Every live check on this site today has been used, so there is no current estimate right now.") +
      (wait ? ` The allowance resets at 00:00 UTC, in about ${wait}.` : " The allowance resets at 00:00 UTC."),
    reset: wait
      ? `Live checks resume at 00:00 UTC (${wait}). The recorded replays are unaffected.`
      : "Live checks resume at 00:00 UTC. The recorded replays are unaffected.",
  };
}
