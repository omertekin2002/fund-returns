// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DATED_HORIZONS,
  MIN_AGREEMENT,
  MIN_VOTE_SHARE,
  MIN_VOTERS,
  returnPeriods,
  returnPeriodsText,
} from "../site/returnperiod.js";

// Weekdays from 1 Aug to 30 Nov 2026, with 30 Oct (a Friday) taken out as a
// holiday, so 1 Nov is a Sunday, 31 Oct a Saturday and the last price date
// before 2 Nov is 29 Oct.
function weekdays(from, to, skip = []) {
  const dates = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const date = new Date(t);
    const day = date.toISOString().slice(0, 10);
    if (![0, 6].includes(date.getUTCDay()) && !skip.includes(day)) dates.push(day);
  }
  return dates;
}
const DATES = weekdays("2026-08-03", "2026-11-30", ["2026-10-30"]);
const at = (day) => {
  const i = DATES.indexOf(day);
  if (i < 0) throw new Error(`${day} is not a price date`);
  return i;
};

// A fund whose prices grow by a different daily step each, so every start
// date gives a distinct ratio, with returns over the given start dates,
// rounded to four decimals as TEFAS does.
function fund(code, step, starts, overrides = {}) {
  const prices = DATES.map((_, i) => Math.round(10 * (1 + step) ** i * 1e6) / 1e6);
  const last = prices.at(-1);
  const returns = Object.fromEntries(
    Object.entries(starts).map(([horizon, day]) => [
      horizon,
      day === null ? null : Math.round((last / prices[at(day)] - 1) * 100 * 1e4) / 1e4,
    ]),
  );
  return { code, prices, returns, ...overrides };
}

const funds = (n, starts, from = 0) =>
  Array.from({ length: n }, (_, i) => fund(`F${from + i}`, 0.001 + (from + i) * 0.0003, starts));

const NOV = { "1m": "2026-11-02", "3m": "2026-08-31" };

test("dates 1M and 3M when every voting fund agrees", () => {
  const periods = returnPeriods(funds(10, NOV), DATES);
  assert.deepEqual(periods, {
    "1m": { start: "2026-11-02", end: "2026-11-30", days: 28 },
    "3m": { start: "2026-08-31", end: "2026-11-30", days: 91 },
  });
  assert.deepEqual(Object.keys(periods), DATED_HORIZONS);
  assert.equal(
    returnPeriodsText(periods),
    "TEFAS's 1M returns run 2 Nov – 30 Nov 2026 (28 days) and its 3M returns 31 Aug – 30 Nov 2026. " +
      "Longer periods carry no date.",
  );
});

test("a start on a day without prices is the next price date", () => {
  // TEFAS starts the 1M return on 30 Oct (a holiday here), so the data's
  // start is the next price date, 2 Nov: whatever the data says is used.
  const dates = DATES;
  assert.ok(!dates.includes("2026-10-30") && !dates.includes("2026-10-31") && !dates.includes("2026-11-01"));
  const periods = returnPeriods(funds(8, { "1m": "2026-11-02" }), dates);
  assert.deepEqual(periods["1m"], { start: "2026-11-02", end: "2026-11-30", days: 28 });
  // A 3M return no fund has is undated.
  assert.equal(periods["3m"], null);
});

test("dates the start the funds agree on, not a calendar rule", () => {
  const periods = returnPeriods(funds(6, { "1m": "2026-10-27", "3m": "2026-08-27" }), DATES);
  assert.deepEqual(periods["1m"], { start: "2026-10-27", end: "2026-11-30", days: 34 });
  assert.deepEqual(periods["3m"], { start: "2026-08-27", end: "2026-11-30", days: 95 });
});

test("flat-priced funds match several dates and don't vote", () => {
  const flat = (code) => ({ code, prices: DATES.map(() => 1), returns: { "1m": 0, "3m": 0 } });
  // 4 voters out of 6 funds with the return: enough to date it.
  const periods = returnPeriods([...funds(4, NOV), flat("Z1"), flat("Z2")], DATES);
  assert.deepEqual(periods["1m"], { start: "2026-11-02", end: "2026-11-30", days: 28 });
  // Flat funds alone date nothing, though they match every date.
  assert.deepEqual(returnPeriods([flat("Z1"), flat("Z2"), flat("Z3"), flat("Z4")], DATES), { "1m": null, "3m": null });
  // And with more flat funds than voters, fewer than half vote.
  const mostlyFlat = [...funds(3, NOV), ...["Z1", "Z2", "Z3", "Z4"].map(flat)];
  assert.ok(3 < 7 * MIN_VOTE_SHARE);
  assert.deepEqual(returnPeriods(mostlyFlat, DATES), { "1m": null, "3m": null });
});

test("a start before the first price date is undated", () => {
  // Returns over a start the window doesn't hold: no price date matches.
  const all = funds(10, NOV);
  const cut = at("2026-09-01");
  const shorter = DATES.slice(cut);
  const trimmed = all.map((f) => ({ ...f, prices: f.prices.slice(cut) }));
  const periods = returnPeriods(trimmed, shorter);
  assert.equal(periods["3m"], null);
  assert.deepEqual(periods["1m"], { start: "2026-11-02", end: "2026-11-30", days: 28 });
});

test("votes that disagree below the agreement threshold leave it undated", () => {
  // 19 of 20 voters agree: exactly 95%, dated.
  const agreeing = [...funds(19, NOV), ...funds(1, { "1m": "2026-11-03", "3m": "2026-09-01" }, 19)];
  assert.ok(19 >= 20 * MIN_AGREEMENT);
  assert.equal(returnPeriods(agreeing, DATES)["1m"].start, "2026-11-02");
  // 18 of 20: undated.
  const split = [...funds(18, NOV), ...funds(2, { "1m": "2026-11-03", "3m": "2026-09-01" }, 18)];
  assert.ok(18 < 20 * MIN_AGREEMENT);
  assert.deepEqual(returnPeriods(split, DATES), { "1m": null, "3m": null });
});

test("too few voters leave it undated", () => {
  assert.equal(MIN_VOTERS, 3);
  assert.deepEqual(returnPeriods(funds(2, NOV), DATES), { "1m": null, "3m": null });
  assert.equal(returnPeriods(funds(3, NOV), DATES)["1m"].start, "2026-11-02");
  // Returns that match no price date at all don't vote.
  const off = funds(10, NOV).map((f) => ({ ...f, returns: { "1m": f.returns["1m"] + 0.5, "3m": f.returns["3m"] + 0.5 } }));
  assert.deepEqual(returnPeriods(off, DATES), { "1m": null, "3m": null });
});

test("missing or null prices and returns don't vote and don't throw", () => {
  const good = funds(4, NOV);
  const odd = [
    { code: "A" },
    { code: "B", returns: null, prices: null },
    { code: "C", returns: { "1m": null }, prices: good[0].prices },
    { code: "D", returns: { "1m": "2.5" }, prices: good[0].prices },
    { code: "E", returns: { "1m": Number.NaN }, prices: good[0].prices },
    { code: "F", returns: good[0].returns, prices: [...good[0].prices.slice(0, -1), null] },
    { code: "G", returns: good[0].returns, prices: good[0].prices.slice(1) },
    {
      code: "H",
      returns: good[0].returns,
      prices: good[0].prices.map((p, i) => (i === at(NOV["1m"]) || i === at(NOV["3m"]) ? null : p)),
    },
    { code: "I", returns: good[0].returns, prices: "1,2,3" },
    null,
  ];
  // F, G, H and I have both returns but can't vote (no last price, prices
  // that don't line up with the dates, no price on the start date, prices
  // that aren't a list), so they count against the vote share: 4 voters of 8
  // funds with a return, exactly half.
  const periods = returnPeriods([...good, ...odd], DATES);
  assert.deepEqual(periods["1m"], { start: "2026-11-02", end: "2026-11-30", days: 28 });
  assert.deepEqual(periods["3m"], { start: "2026-08-31", end: "2026-11-30", days: 91 });
  // One more fund that can't vote, and fewer than half do.
  assert.deepEqual(returnPeriods([...good, ...odd, { ...odd[5], code: "J" }], DATES), { "1m": null, "3m": null });
  assert.deepEqual(returnPeriods(odd, DATES), { "1m": null, "3m": null });
});

test("missing or invalid price dates leave every period undated", () => {
  const all = funds(10, NOV);
  for (const priceDates of [
    undefined,
    null,
    [],
    ["2026-11-30"],
    "2026-11-30",
    [...DATES.slice(0, -1), "30.11.2026"],
    [...DATES.slice(0, -1), null],
  ]) {
    assert.deepEqual(returnPeriods(all, priceDates), { "1m": null, "3m": null }, JSON.stringify(priceDates)?.slice(-40));
  }
  for (const list of [undefined, null, "funds", {}]) {
    assert.deepEqual(returnPeriods(list, DATES), { "1m": null, "3m": null });
  }
  assert.equal(returnPeriodsText(returnPeriods(null, null)), "TEFAS's period returns carry no date.");
});

test("the sentence names what can be dated", () => {
  const month = { start: "2026-11-02", end: "2026-11-30", days: 28 };
  const quarter = { start: "2026-08-31", end: "2026-11-30", days: 91 };
  assert.equal(
    returnPeriodsText({ "1m": month, "3m": null }),
    "TEFAS's 1M returns run 2 Nov – 30 Nov 2026 (28 days). Its other period returns carry no date.",
  );
  assert.equal(
    returnPeriodsText({ "1m": null, "3m": quarter }),
    "TEFAS's 3M returns run 31 Aug – 30 Nov 2026. Its other period returns carry no date.",
  );
  assert.equal(returnPeriodsText({ "1m": null, "3m": null }), "TEFAS's period returns carry no date.");
  assert.equal(returnPeriodsText(undefined), "TEFAS's period returns carry no date.");
  assert.equal(
    returnPeriodsText({ "1m": { start: "2026-12-29", end: "2027-01-28", days: 30 }, "3m": null }),
    "TEFAS's 1M returns run 29 Dec 2026 – 28 Jan 2027 (30 days). Its other period returns carry no date.",
  );
  assert.equal(
    returnPeriodsText({ "1m": { start: "2026-11-29", end: "2026-11-30", days: 1 }, "3m": null }),
    "TEFAS's 1M returns run 29 Nov – 30 Nov 2026 (1 day). Its other period returns carry no date.",
  );
});

test("large returns match within a tolerance widened by the gross return", () => {
  // Funds up over 80% in a month, whose returns are 0.015 points off the
  // price ratio (prices of a few kuruş round to six decimals): a match within
  // 0.01 × (1 + r) points, though not within 0.01.
  const triple = (code, k) => {
    const prices = DATES.map((_, i) => Math.round(0.05 * (1 + 0.03 + k * 1e-3) ** i * 1e6) / 1e6);
    const r = Math.round((prices.at(-1) / prices[at("2026-11-02")] - 1) * 100 * 1e4) / 1e4 + 0.015;
    return { code, prices, returns: { "1m": r } };
  };
  const fast = [triple("T1", 1), triple("T2", 2), triple("T3", 3)];
  assert.ok(fast.every((f) => f.returns["1m"] > 80));
  assert.equal(returnPeriods(fast, DATES)["1m"].start, "2026-11-02");
});

// The committed data files: dated, ending on the last price date. No
// specific start is asserted, so the test keeps passing as the data changes.
for (const file of ["funds.json", "previous.json"]) {
  test(`dates 1M and 3M in the committed ${file}`, () => {
    const data = JSON.parse(readFileSync(new URL(`../site/data/${file}`, import.meta.url), "utf8"));
    const started = performance.now();
    const periods = returnPeriods(data.funds, data.priceDates);
    const elapsed = performance.now() - started;
    const last = data.priceDates.at(-1);
    for (const horizon of DATED_HORIZONS) {
      const period = periods[horizon];
      assert.ok(period, `${horizon} is undated in ${file}`);
      assert.equal(period.end, last);
      assert.ok(data.priceDates.includes(period.start) && period.start < last);
    }
    assert.ok(periods["1m"].start > periods["3m"].start);
    assert.ok(periods["1m"].days >= 25 && periods["1m"].days <= 35, `1M runs ${periods["1m"].days} days`);
    // Generous, so a slow CI machine doesn't fail it; locally it takes a few ms.
    assert.ok(elapsed < 500, `took ${elapsed} ms`);
  });
}
