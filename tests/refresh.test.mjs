// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isNewEdition, RECHECK_AFTER_MS, shouldRecheck } from "../site/refresh.js";

const MINUTE = 60 * 1000;
const LOADED = Date.parse("2026-11-27T07:20:00Z");

test("the throttle is 10 minutes", () => {
  assert.equal(RECHECK_AFTER_MS, 10 * MINUTE);
});

test("no check within 10 minutes of the last load or check", () => {
  assert.equal(shouldRecheck(LOADED, LOADED), false);
  assert.equal(shouldRecheck(LOADED, LOADED + MINUTE), false);
  assert.equal(shouldRecheck(LOADED, LOADED + 10 * MINUTE - 1), false);
});

test("a check from 10 minutes on", () => {
  assert.equal(shouldRecheck(LOADED, LOADED + 10 * MINUTE), true);
  assert.equal(shouldRecheck(LOADED, LOADED + 3 * 24 * 60 * MINUTE), true);
});

test("a check when the last time is unknown or the clock went back", () => {
  for (const value of [undefined, null, NaN, Infinity, "2026-11-27"]) {
    assert.equal(shouldRecheck(value, LOADED), true, `last check ${String(value)}`);
  }
  assert.equal(shouldRecheck(LOADED, LOADED - MINUTE), true);
});

const FRIDAY = "2026-11-27T07:15:34.000000+00:00";
const MONDAY = "2026-11-30T07:15:12.000000+00:00";

test("a different fetchedAt is a new edition", () => {
  assert.equal(isNewEdition(FRIDAY, MONDAY), true);
  // An older one too: the page should show what is served.
  assert.equal(isNewEdition(MONDAY, FRIDAY), true);
  // A page showing no edition, or one without a fetch time.
  assert.equal(isNewEdition(null, MONDAY), true);
});

test("the same fetchedAt is the same edition", () => {
  assert.equal(isNewEdition(FRIDAY, FRIDAY), false);
});

test("a served file without a fetchedAt string is not a new edition", () => {
  for (const value of [undefined, null, 42, {}]) {
    assert.equal(isNewEdition(FRIDAY, value), false, `served ${JSON.stringify(value)}`);
    assert.equal(isNewEdition(null, value), false, `served ${JSON.stringify(value)} with none shown`);
  }
});
