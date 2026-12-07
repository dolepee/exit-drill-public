import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { capMessage } from "../web/assets/cap-message.mjs";

const html = readFileSync(new URL("../web/check/index.html", import.meta.url), "utf8");
const script = readFileSync(new URL("../web/assets/check.mjs", import.meta.url), "utf8");

test("a spent allowance says so, with the reset time and both replays", () => {
  const message = capMessage({ retryAfterSeconds: 3600 * 3 + 60 * 12 });
  assert.equal(message.status, "Daily live-check allowance used");
  assert.match(message.note, /allowance resets at 00:00 UTC/);
  assert.match(message.note, /3h 12m/);
  assert.match(message.reset, /replays are unaffected/);
});

test("a missing retry hint still names the reset without inventing one", () => {
  for (const value of [undefined, null, "abc", 0, -5]) {
    const message = capMessage({ retryAfterSeconds: value });
    assert.match(message.note, /resets at 00:00 UTC\./);
    assert.doesNotMatch(message.note, /in about/);
  }
});

test("minutes only is rendered in minutes", () => {
  assert.match(capMessage({ retryAfterSeconds: 600 }).note, /10m/);
});

test("the page handles 429 as an allowance state, not an outage", () => {
  assert.match(script, /status===429/);
  assert.match(script, /DAILY_CAP_REACHED/);
  assert.doesNotMatch(script, /Daily live-check allowance used'?\s*;?\s*$[\s\S]{0,80}Try again later/);
});

test("both recorded replays are linked from the allowance state", () => {
  const option = html.match(/<p id="recorded-option"[^>]*>[\s\S]*?<\/p>/)[0];
  assert.match(option, /href="\/"/);
  assert.match(option, /href="\/rescue\/"/);
});

test("the page never claims a cold offline visit works", () => {
  const note = html.match(/<p id="live-cap-note"[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.match(note, /already have open keeps working/);
  assert.match(note, /fresh visit or a reload still needs a connection/);
  assert.doesNotMatch(note, /works offline|offline mode|available offline/i);
});
