// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changesSummary,
  changesSummaryParts,
  classifyFunds,
  membershipChanges,
  PERIOD_CHANGE_DAYS,
  periodChangeText,
  previousDate,
} from "../site/changes.js";
import { returnPeriods } from "../site/returnperiod.js";
import { RISK_FREE_UMBRELLA } from "../site/sharpe.js";

const PASSING_RETURNS = { "1m": 5, "3m": 15, "6m": 30, "1y": 60, ytd: 40, "3y": 200, "5y": null };
const FAILING_RETURNS = { ...PASSING_RETURNS, "1m": 1 };

const fund = (code, returns = PASSING_RETURNS, extra = {}) => ({
  code,
  umbrella: "Hisse Senedi Şemsiye Fonu",
  returns,
  prices: [],
  ...extra,
});

// Prices that start at 1 and grow by the given daily returns.
const pricesFrom = (returns) => returns.reduce((prices, r) => [...prices, prices.at(-1) * (1 + r)], [1]);

test("classifyFunds adds the Sharpe ratio and the exclusion reason", () => {
  const [passing, failing] = classifyFunds([fund("AAA"), fund("BBB", FAILING_RETURNS)]);
  assert.equal(passing.code, "AAA");
  assert.equal(passing.sharpe, null); // no prices
  assert.equal(passing.reason, null);
  assert.deepEqual(failing.reason, { rule: "min-1m", detail: "1M 1.00% < 3%" });
});

test("classifyFunds keeps the other fields and doesn't change its input", () => {
  const input = [fund("AAA", PASSING_RETURNS, { name: "ÖRNEK FON", risk: 6 })];
  const copy = structuredClone(input);
  const [result] = classifyFunds(input);
  assert.equal(result.name, "ÖRNEK FON");
  assert.equal(result.risk, 6);
  assert.deepEqual(input, copy);
});

test("classifyFunds works out Sharpe against the money market funds in the same list", () => {
  // Steady money market funds earn 0.1% a day; a fund that loses a little
  // every day against them is out on the Sharpe rule.
  const days = 30;
  const steady = pricesFrom(Array(days).fill(0.001));
  const losing = pricesFrom(Array.from({ length: days }, (_, i) => (i % 2 ? -0.001 : 0.0005)));
  const funds = classifyFunds([
    fund("MM1", PASSING_RETURNS, { umbrella: RISK_FREE_UMBRELLA, prices: steady }),
    fund("MM2", PASSING_RETURNS, { umbrella: RISK_FREE_UMBRELLA, prices: steady }),
    fund("LOS", PASSING_RETURNS, { prices: losing }),
  ]);
  const los = funds.find((f) => f.code === "LOS");
  assert.ok(los.sharpe < 0);
  assert.equal(los.reason.rule, "min-sharpe");
});

test("classifyFunds marks a ratio based on clearly less than the whole window", () => {
  const days = 100;
  const steady = pricesFrom(Array(days).fill(0.001));
  const moving = pricesFrom(Array.from({ length: days }, (_, i) => (i % 2 ? -0.001 : 0.004)));
  const from = (prices, first) => prices.map((price, day) => (day < first ? null : price));
  const funds = classifyFunds([
    fund("MM1", PASSING_RETURNS, { umbrella: RISK_FREE_UMBRELLA, prices: steady }),
    fund("OLD", PASSING_RETURNS, { prices: moving }),
    fund("GAP", PASSING_RETURNS, { prices: moving.map((price, day) => (day === 50 ? null : price)) }),
    fund("NEW", PASSING_RETURNS, { prices: from(moving, 58) }),
    fund("TOO", PASSING_RETURNS, { prices: from(moving, 95) }),
  ]);
  const short = Object.fromEntries(funds.map((f) => [f.code, f.sharpeShort]));
  assert.equal(short.OLD, null);
  assert.equal(short.GAP, null);
  assert.deepEqual(short.NEW, { returns: 42, of: 100, months: 2 });
  // Without a ratio there is nothing to mark.
  assert.equal(funds.find((f) => f.code === "TOO").sharpe, null);
  assert.equal(short.TOO, null);
});

const changes = (current, previous) => membershipChanges(classifyFunds(current), classifyFunds(previous));

test("a fund that passes now but didn't before entered", () => {
  assert.deepEqual(changes([fund("AAA")], [fund("AAA", FAILING_RETURNS)]), {
    entered: ["AAA"],
    left: [],
    gone: [],
  });
});

test("a fund that passed before but doesn't now left", () => {
  assert.deepEqual(changes([fund("AAA", FAILING_RETURNS)], [fund("AAA")]), {
    entered: [],
    left: ["AAA"],
    gone: [],
  });
});

test("funds that pass or fail both times are unchanged", () => {
  const funds = [fund("AAA"), fund("BBB", FAILING_RETURNS)];
  assert.deepEqual(changes(funds, funds), { entered: [], left: [], gone: [] });
});

test("a passing fund new to the data entered; a failing one didn't", () => {
  assert.deepEqual(changes([fund("AAA"), fund("NEW"), fund("BAD", FAILING_RETURNS)], [fund("AAA")]), {
    entered: ["NEW"],
    left: [],
    gone: [],
  });
});

test("a passing fund gone from the data left, and is listed as gone", () => {
  assert.deepEqual(changes([fund("AAA")], [fund("AAA"), fund("OLD"), fund("BAD", FAILING_RETURNS)]), {
    entered: [],
    left: ["OLD"],
    gone: ["OLD"],
  });
});

test("the lists are sorted by code", () => {
  const result = changes(
    [fund("ZZZ"), fund("AAA"), fund("MMM", FAILING_RETURNS)],
    [fund("MMM"), fund("YYY"), fund("BBB")],
  );
  assert.deepEqual(result, { entered: ["AAA", "ZZZ"], left: ["BBB", "MMM", "YYY"], gone: ["BBB", "YYY"] });
});

test("the summary counts the funds that entered and left, dated in Istanbul time", () => {
  // 22:30 UTC on 26 Oct is already 27 Oct in Istanbul.
  const at = "2026-10-26T22:30:00Z";
  assert.equal(
    changesSummary({ entered: ["A", "B", "C"], left: ["D", "E"], gone: [] }, at),
    "Since 27 Oct 2026: 3 funds entered, 2 left the passing list.",
  );
  assert.equal(
    changesSummary({ entered: ["A"], left: [], gone: [] }, at),
    "Since 27 Oct 2026: 1 fund entered the passing list.",
  );
  assert.equal(
    changesSummary({ entered: [], left: ["D"], gone: [] }, at),
    "Since 27 Oct 2026: 1 fund left the passing list.",
  );
  assert.equal(
    changesSummary({ entered: [], left: [], gone: [] }, at),
    "Since 27 Oct 2026: no fund entered or left the passing list.",
  );
});

test("the summary counts the funds gone from the data apart, and lists them by code", () => {
  const at = "2026-10-27T07:15:00Z";
  // The "left" count is the funds that still have a row, which its link shows.
  assert.equal(
    changesSummary({ entered: ["A"], left: ["D", "OLD1", "OLD2"], gone: ["OLD1", "OLD2"] }, at),
    "Since 27 Oct 2026: 1 fund entered, 1 left the passing list. " +
      "2 more funds left the passing list and are no longer in the data: OLD1, OLD2.",
  );
  assert.equal(
    changesSummary({ entered: ["A"], left: ["OLD"], gone: ["OLD"] }, at),
    "Since 27 Oct 2026: 1 fund entered the passing list. " +
      "1 more fund left the passing list and is no longer in the data: OLD.",
  );
  assert.equal(
    changesSummary({ entered: [], left: ["OLD"], gone: ["OLD"] }, at),
    "Since 27 Oct 2026: 1 fund left the passing list and is no longer in the data: OLD.",
  );
  assert.equal(
    changesSummary({ entered: [], left: ["OLD1", "OLD2"], gone: ["OLD1", "OLD2"] }, at),
    "Since 27 Oct 2026: 2 funds left the passing list and are no longer in the data: OLD1, OLD2.",
  );
});

test("the summary works without a valid previous update time", () => {
  for (const at of [undefined, null, "not a date", 5, "2026-02-30T07:15:00Z"]) {
    assert.equal(
      changesSummary({ entered: [], left: ["D"], gone: [] }, at),
      "Since the previous update: 1 fund left the passing list.",
    );
  }
});

test("the summary's parts mark the non-zero counts as links to those funds", () => {
  const at = "2026-10-27T07:15:00Z";
  const text = (parts) => parts.map((p) => (typeof p === "string" ? p : p.text)).join("");
  const links = (parts) => parts.filter((p) => typeof p !== "string");
  for (const [changes, expected] of [
    [
      { entered: ["A", "B", "C"], left: ["D", "E"], gone: [] },
      [
        { text: "3 funds entered", changed: "entered" },
        { text: "2 left", changed: "left" },
      ],
    ],
    [{ entered: ["A"], left: [], gone: [] }, [{ text: "1 fund entered", changed: "entered" }]],
    // Funds gone from the data have no row, so the link doesn't count them.
    [{ entered: [], left: ["D", "OLD"], gone: ["OLD"] }, [{ text: "1 fund left", changed: "left" }]],
    [{ entered: [], left: ["OLD"], gone: ["OLD"] }, []],
    [{ entered: [], left: [], gone: [] }, []],
  ]) {
    const parts = changesSummaryParts(changes, at);
    assert.deepEqual(links(parts), expected);
    // Joined, the parts are the summary, so the page's text is unchanged.
    assert.equal(text(parts), changesSummary(changes, at));
  }
  // The codes of funds gone from the data stay plain text.
  const parts = changesSummaryParts({ entered: [], left: ["D", "OLD"], gone: ["OLD"] }, at);
  assert.equal(parts.at(-1), " 1 more fund left the passing list and is no longer in the data: OLD.");
});

test("previousDate is the previous update's day in Istanbul time, or null", () => {
  assert.equal(previousDate("2026-10-26T22:30:00Z"), "27 Oct 2026");
  assert.equal(previousDate("2026-10-29T07:15:00Z"), "29 Oct 2026");
  for (const at of [undefined, null, "", "not a date", 5]) assert.equal(previousDate(at), null);
});

test("previousDate rejects impossible calendar dates without rejecting leap days or offset day changes", () => {
  for (const at of ["2026-02-30T07:15:00Z", "2026-02-30T07:15:00+03:00", "2025-02-29T07:15:00Z", "2026-04-31T07:15:00Z"]) {
    assert.equal(previousDate(at), null, at);
  }
  assert.equal(previousDate("2024-02-29T07:15:00Z"), "29 Feb 2024");
  assert.equal(previousDate("2024-02-29T23:30:00-03:00"), "1 Mar 2024");
});

// returnPeriods-shaped results whose 1M period starts `days` before the end
// (and an undated 3M period, which periodChangeText ignores).
const periodsOf = (days, end = "2026-11-30") => {
  if (days === null) return { "1m": null, "3m": null };
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { "1m": { start, end, days }, "3m": null };
};
const PREVIOUS_AT = "2026-11-27T07:15:00Z";

test("the period sentence says when TEFAS's 1M period is shorter than at the previous update", () => {
  assert.equal(
    periodChangeText(periodsOf(28), periodsOf(31, "2026-11-27"), PREVIOUS_AT),
    "TEFAS's 1M returns now cover 28 days against 31 on 27 Nov 2026, so they span 3 fewer days.",
  );
});

test("the period sentence says when TEFAS's 1M period is longer", () => {
  assert.equal(
    periodChangeText(periodsOf(31), periodsOf(29, "2026-11-27"), PREVIOUS_AT),
    "TEFAS's 1M returns now cover 31 days against 29 on 27 Nov 2026, so they span 2 more days.",
  );
});

test("there is no period sentence when the 1M lengths differ by less than 2 days", () => {
  assert.equal(PERIOD_CHANGE_DAYS, 2);
  for (const [now, before] of [
    [30, 31],
    [31, 30],
    [31, 31],
    [28, 28],
  ]) {
    assert.equal(periodChangeText(periodsOf(now), periodsOf(before), PREVIOUS_AT), null, `${now} vs ${before}`);
  }
});

test("there is no period sentence when either 1M period isn't dated", () => {
  for (const [current, previous] of [
    [periodsOf(28), periodsOf(null)],
    [periodsOf(null), periodsOf(31)],
    [periodsOf(null), periodsOf(null)],
    [periodsOf(28), null],
    [null, periodsOf(31)],
    [periodsOf(28), {}],
  ]) {
    assert.equal(periodChangeText(current, previous, PREVIOUS_AT), null);
  }
});

test("a previous update without price dates gives no period sentence", () => {
  // returnPeriods leaves every horizon undated without valid priceDates.
  const previous = returnPeriods([fund("AAA")], undefined);
  assert.equal(periodChangeText(periodsOf(28), previous, PREVIOUS_AT), null);
});

test("the period sentence works without a valid previous update time", () => {
  for (const at of [undefined, null, "", "not a date", "2026-02-30T07:15:00Z"]) {
    assert.equal(
      periodChangeText(periodsOf(28), periodsOf(31), at),
      "TEFAS's 1M returns now cover 28 days against 31 at the previous update, so they span 3 fewer days.",
    );
  }
});

test("the period sentence counts single days in the singular", () => {
  // The 2-day threshold rules out a 1-day difference; a lower one shows the wording.
  assert.equal(
    periodChangeText(periodsOf(30), periodsOf(31), PREVIOUS_AT, 1),
    "TEFAS's 1M returns now cover 30 days against 31 on 27 Nov 2026, so they span 1 fewer day.",
  );
  assert.equal(
    periodChangeText(periodsOf(1), periodsOf(3), PREVIOUS_AT),
    "TEFAS's 1M returns now cover 1 day against 3 on 27 Nov 2026, so they span 2 fewer days.",
  );
  assert.match(periodChangeText(periodsOf(31), periodsOf(30), PREVIOUS_AT, 1), /span 1 more day\.$/);
});
