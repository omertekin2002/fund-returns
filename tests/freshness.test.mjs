// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  freshnessNotes,
  isLate,
  isStale,
  istanbulDate,
  lateText,
  previousWeekday,
  pricesBehind,
  pricesBehindText,
} from "../site/freshness.js";

// Istanbul is UTC+3 all year, so these UTC times are 10:15 Istanbul time.
const THURSDAY = "2026-10-22T07:15:00Z";
const FRIDAY = "2026-10-23T07:15:36Z";
// `now` values, given in Istanbul time.
const at = (local) => new Date(`${local}+03:00`);

test("Friday's data is fresh over the weekend and on Monday", () => {
  assert.equal(isStale(FRIDAY, at("2026-10-24T12:00:00")), false); // Saturday
  assert.equal(isStale(FRIDAY, at("2026-10-25T23:59:00")), false); // Sunday
  assert.equal(isStale(FRIDAY, at("2026-10-26T09:00:00")), false); // Monday morning
  assert.equal(isStale(FRIDAY, at("2026-10-26T23:59:00")), false); // Monday night
});

test("Friday's data is stale once Monday has gone by", () => {
  assert.equal(isStale(FRIDAY, at("2026-10-27T00:01:00")), true); // Tuesday 00:01
});

test("Thursday's data is stale on Monday and over the weekend", () => {
  assert.equal(isStale(THURSDAY, at("2026-10-26T09:00:00")), true); // Monday: Friday missed
  assert.equal(isStale(THURSDAY, at("2026-10-24T12:00:00")), true); // Saturday
  assert.equal(isStale(THURSDAY, at("2026-10-25T12:00:00")), true); // Sunday
});

test("data is fresh on the day it was fetched and the weekday after", () => {
  assert.equal(isStale(FRIDAY, at("2026-10-23T10:20:00")), false);
  assert.equal(isStale(THURSDAY, at("2026-10-23T17:40:00")), false); // late fallback run
  assert.equal(isStale(THURSDAY, at("2026-10-23T23:59:00")), false);
});

test("dates are Istanbul dates, not UTC dates", () => {
  // Thursday 22:30 UTC is Friday 01:30 in Istanbul.
  assert.equal(istanbulDate(new Date("2026-10-22T22:30:00Z")), "2026-10-23");
  assert.equal(isStale("2026-10-22T22:30:00Z", at("2026-10-26T09:00:00")), false);
  // Thursday 20:59 UTC is still Thursday (23:59) in Istanbul.
  assert.equal(isStale("2026-10-22T20:59:00Z", at("2026-10-26T09:00:00")), true);
  // Monday 22:30 UTC is Tuesday 01:30 in Istanbul: Friday's data is stale.
  assert.equal(isStale(FRIDAY, new Date("2026-10-26T22:30:00Z")), true);
  assert.equal(isStale(FRIDAY, new Date("2026-10-26T20:30:00Z")), false);
});

test("the previous weekday skips weekends", () => {
  assert.equal(previousWeekday("2026-10-26"), "2026-10-23"); // Monday → Friday
  assert.equal(previousWeekday("2026-10-25"), "2026-10-23"); // Sunday → Friday
  assert.equal(previousWeekday("2026-10-24"), "2026-10-23"); // Saturday → Friday
  assert.equal(previousWeekday("2026-10-27"), "2026-10-26"); // Tuesday → Monday
  assert.equal(previousWeekday("2026-11-02"), "2026-10-30"); // across a month
});

test("a missing or invalid fetchedAt is stale and does not throw", () => {
  const now = at("2026-10-26T09:00:00");
  for (const value of [undefined, null, "", "not a date", 42, {}, "2026-13-45T00:00:00Z"]) {
    assert.equal(isStale(value, now), true, `fetchedAt ${JSON.stringify(value)}`);
  }
  assert.equal(istanbulDate(new Date("nope")), null);
});

// Fetch times, given in Istanbul time.
const fetched = (local) => new Date(`${local}+03:00`).toISOString();
const FRIDAY_FETCH = fetched("2026-11-27T10:15:00");
const MONDAY_FETCH = fetched("2026-11-30T10:15:00");

test("prices from the fetch day or the weekday before are not behind", () => {
  assert.equal(pricesBehind(FRIDAY_FETCH, "2026-11-27"), false); // same day
  assert.equal(pricesBehind(FRIDAY_FETCH, "2026-11-26"), false); // one weekday (a holiday)
  assert.equal(pricesBehind(fetched("2026-10-29T10:15:00"), "2026-10-28"), false); // the 2026-10-29 holiday
  assert.equal(pricesBehindText(FRIDAY_FETCH, "2026-11-26"), null);
});

test("prices two or more weekdays before the fetch day are behind", () => {
  assert.equal(pricesBehind(FRIDAY_FETCH, "2026-11-25"), true); // two weekdays
  assert.equal(pricesBehind(FRIDAY_FETCH, "2026-11-20"), true); // a week
  assert.equal(
    pricesBehindText(FRIDAY_FETCH, "2026-11-20"),
    "TEFAS prices end on 20 Nov 2026, before this update on 27 Nov 2026: " +
      "the Sharpe ratios and 4-week price lines stop at that day.",
  );
});

test("weekends are skipped: a Monday fetch allows Friday's prices, not Thursday's", () => {
  assert.equal(pricesBehind(MONDAY_FETCH, "2026-11-27"), false); // Friday
  assert.equal(pricesBehind(MONDAY_FETCH, "2026-11-26"), true); // Thursday
  // A weekend fetch (a manual run) allows Friday's prices too.
  assert.equal(pricesBehind(fetched("2026-11-29T12:00:00"), "2026-11-27"), false);
  assert.equal(pricesBehind(fetched("2026-11-29T12:00:00"), "2026-11-26"), true);
});

test("prices later than the fetch day are not behind", () => {
  assert.equal(pricesBehind(FRIDAY_FETCH, "2026-11-30"), false);
});

test("the fetch day is the Istanbul day, not the UTC day", () => {
  // Monday 22:38 UTC is Tuesday 01:38 in Istanbul (the 00:38 duplicate run):
  // Monday's prices are one weekday behind, Friday's are two.
  const afterMidnight = "2026-11-23T22:38:00Z";
  assert.equal(pricesBehind(afterMidnight, "2026-11-23"), false);
  assert.equal(pricesBehind(afterMidnight, "2026-11-20"), true);
  assert.match(pricesBehindText(afterMidnight, "2026-11-20"), /before this update on 24 Nov 2026/);
  // Monday 20:59 UTC is still Monday (23:59) in Istanbul: Friday's prices are fine.
  assert.equal(pricesBehind("2026-11-23T20:59:00Z", "2026-11-20"), false);
});

test("a missing or invalid fetchedAt or last price date is not behind and does not throw", () => {
  for (const value of [undefined, null, "", "not a date", 42, {}, "2026-13-45T00:00:00Z"]) {
    assert.equal(pricesBehind(value, "2026-11-20"), false, `fetchedAt ${JSON.stringify(value)}`);
    assert.equal(pricesBehindText(value, "2026-11-20"), null);
  }
  for (const value of [undefined, null, "", "20 Nov 2026", "2026-11-31", "2026-11-20T00:00:00Z", 20261120, {}]) {
    assert.equal(pricesBehind(FRIDAY_FETCH, value), false, `last price date ${JSON.stringify(value)}`);
    assert.equal(pricesBehindText(FRIDAY_FETCH, value), null);
  }
});

// isLate: today's 10:15 update hasn't landed by 11:00 Istanbul time.
const FRI_27 = fetched("2026-11-27T10:15:34"); // Friday
const THU_26 = fetched("2026-11-26T10:15:30"); // Thursday

test("Friday's update is late on Monday from 11:00, not at 10:59", () => {
  assert.equal(isLate(FRI_27, at("2026-11-30T10:59:59")), false);
  assert.equal(isLate(FRI_27, at("2026-11-30T11:00:00")), true);
  assert.equal(isLate(FRI_27, at("2026-11-30T11:05:00")), true);
  assert.equal(isLate(FRI_27, at("2026-11-30T23:59:00")), true);
  assert.equal(isLate(FRI_27, at("2026-11-30T09:00:00")), false); // before the run
});

test("Thursday's update is late on Friday from 11:00", () => {
  assert.equal(isLate(THU_26, at("2026-11-27T10:59:00")), false);
  assert.equal(isLate(THU_26, at("2026-11-27T11:00:00")), true);
});

test("nothing is late at the weekend", () => {
  for (const now of ["2026-11-28T11:05:00", "2026-11-28T23:00:00", "2026-11-29T12:00:00"]) {
    assert.equal(isLate(FRI_27, at(now)), false, now);
  }
});

test("an update fetched today is not late, whatever its price date", () => {
  assert.equal(isLate(FRI_27, at("2026-11-27T10:20:00")), false);
  assert.equal(isLate(FRI_27, at("2026-11-27T11:30:00")), false);
  assert.equal(isLate(FRI_27, at("2026-11-27T23:59:00")), false);
  // A holiday edition: fetched today, prices from the day before.
  const holiday = fetched("2026-10-29T10:15:00");
  assert.equal(pricesBehind(holiday, "2026-10-28"), false);
  assert.equal(isLate(holiday, at("2026-10-29T15:00:00")), false);
  // A late fallback run that landed after 11:00 is today's update too.
  assert.equal(isLate(fetched("2026-11-30T17:40:00"), at("2026-11-30T18:00:00")), false);
});

test("a stale update is never late, so only the stale warning shows", () => {
  // Thursday's update on Monday: Friday was missed.
  assert.equal(isStale(THU_26, at("2026-11-30T11:05:00")), true);
  assert.equal(isLate(THU_26, at("2026-11-30T11:05:00")), false);
  assert.equal(lateText(THU_26, at("2026-11-30T11:05:00")), null);
});

test("late uses Istanbul days and times, not UTC ones", () => {
  // Monday 08:05 UTC is 11:05 in Istanbul; 07:59 UTC is 10:59.
  assert.equal(isLate(FRI_27, new Date("2026-11-30T08:05:00Z")), true);
  assert.equal(isLate(FRI_27, new Date("2026-11-30T07:59:00Z")), false);
  // A run at 22:30 UTC on Thursday is Friday 01:30 in Istanbul: it is Friday's
  // edition, so not late on Friday, and late on Monday at 11:00.
  assert.equal(isLate("2026-11-26T22:30:00Z", at("2026-11-27T11:30:00")), false);
  assert.equal(isLate("2026-11-26T22:30:00Z", at("2026-11-30T11:00:00")), true);
  // Thursday 20:59 UTC is still Thursday (23:59) in Istanbul: late on Friday.
  assert.equal(isLate("2026-11-26T20:59:00Z", at("2026-11-27T11:30:00")), true);
  // Monday 21:30 UTC is Tuesday 00:30 in Istanbul: Monday's update is not
  // late before 11:00 on Tuesday.
  assert.equal(isLate(fetched("2026-11-30T10:15:00"), new Date("2026-11-30T21:30:00Z")), false);
  // Sunday 21:30 UTC is Monday 00:30 in Istanbul, a weekday but before 11:00.
  assert.equal(isLate(FRI_27, new Date("2026-11-29T21:30:00Z")), false);
  // Monday 20:59 UTC is still Monday (23:59) in Istanbul: late.
  assert.equal(isLate(FRI_27, new Date("2026-11-30T20:59:00Z")), true);
});

test("the late note names the edition shown", () => {
  assert.equal(
    lateText(FRI_27, at("2026-11-30T11:05:00")),
    "Today's update hasn't arrived yet: it normally lands around 10:15 Istanbul time. " +
      "These figures are from the update on 27 Nov 2026, 10:15.",
  );
  assert.equal(lateText(FRI_27, at("2026-11-30T10:59:00")), null);
  assert.doesNotMatch(lateText(FRI_27, at("2026-11-30T11:05:00")), /out of date/);
});

test("a missing or invalid fetchedAt or now is not late and does not throw", () => {
  const now = at("2026-11-30T11:05:00");
  for (const value of [undefined, null, "", "not a date", 42, {}, "2026-13-45T00:00:00Z"]) {
    assert.equal(isLate(value, now), false, `fetchedAt ${JSON.stringify(value)}`);
    assert.equal(lateText(value, now), null);
  }
  assert.equal(isLate(FRI_27, new Date("nope")), false);
});

// freshnessNotes: the summary sentences and the warning line, worked out at
// load and again when an open page comes back into view.
const STATUS_STALE = " The latest daily update is missing, so these figures may be out of date.";
const STATUS_LATE = " Today's update hasn't arrived yet, so these figures are from an earlier day.";
const STATUS_BEHIND =
  " The latest TEFAS prices are older than this update, so the Sharpe ratios and price lines stop at an earlier day.";

test("freshnessNotes says nothing for a fresh update with current prices", () => {
  assert.deepEqual(freshnessNotes(FRI_27, "2026-11-27", at("2026-11-27T10:20:00")), { status: "", warning: null });
  // Friday's edition over the weekend and on Monday before 11:00.
  assert.deepEqual(freshnessNotes(FRI_27, "2026-11-27", at("2026-11-30T10:59:00")), { status: "", warning: null });
});

test("freshnessNotes turns late on Monday at 11:00 with Friday's edition", () => {
  const now = at("2026-11-30T11:05:00");
  assert.deepEqual(freshnessNotes(FRI_27, "2026-11-27", now), {
    status: STATUS_LATE,
    warning: lateText(FRI_27, now),
  });
});

test("freshnessNotes turns stale, not late, once a whole weekday has gone by", () => {
  const { status, warning } = freshnessNotes(FRI_27, "2026-11-27", at("2026-12-01T11:05:00"));
  assert.equal(status, STATUS_STALE);
  assert.equal(
    warning,
    "Data may be out of date: last updated 27 Nov 2026, 10:15 Istanbul time. The daily update has not run since.",
  );
});

test("freshnessNotes says the update time is unknown for an unreadable fetchedAt", () => {
  for (const value of [undefined, null, "", "not a date"]) {
    assert.deepEqual(freshnessNotes(value, "2026-11-27", at("2026-11-27T10:20:00")), {
      status: STATUS_STALE,
      warning: "Data may be out of date: the time of the last update is unknown.",
    });
  }
});

test("freshnessNotes says both when the prices lag too, the update first", () => {
  const now = at("2026-11-30T11:05:00");
  assert.deepEqual(freshnessNotes(FRI_27, "2026-11-20", now), {
    status: STATUS_LATE + STATUS_BEHIND,
    warning: `${lateText(FRI_27, now)} ${pricesBehindText(FRI_27, "2026-11-20")}`,
  });
  const stale = freshnessNotes(FRI_27, "2026-11-20", at("2026-12-02T09:00:00"));
  assert.equal(stale.status, STATUS_STALE + STATUS_BEHIND);
  assert.match(stale.warning, /^Data may be out of date: .* The daily update has not run since\. TEFAS prices end on /);
});
