// Which dates TEFAS's 1M and 3M returns cover, worked out from the prices in
// the data file. TEFAS gives no date for its period returns, but each one is a
// fund's price on the last price date divided by its price on a start date,
// and every fund shares the start date. So for each fund the start dates
// whose price ratio matches its return are found, the funds that match
// exactly one date vote for it, and a horizon is dated only when enough funds
// vote and nearly all of them agree. TEFAS's calendar rule (the same day of
// the earlier month, moved to the next price date) is not encoded: the dates
// are read from the data, so a change at TEFAS shows up as an undated period,
// not a wrong date.

import { dateRange, priceWindow } from "./coverage.js";

// The horizons that are dated. Longer ones (6M, 1Y, YTD, 3Y, 5Y) start at or
// before the first day of the six-month price window: out of its reach, or at
// its very edge, so they are left undated.
export const DATED_HORIZONS = ["1m", "3m"];

// A return matches a start date when the price ratio is within 0.01
// percentage points of it: TEFAS rounds returns to four decimals and prices to
// six, so a true match is well inside that, while the next price date's ratio
// is usually further off. It is widened in proportion to the gross return
// (1 + r), since price rounding errors grow with it.
export const MATCH_TOLERANCE = 0.01;

// At least half the funds with the return must vote (match exactly one date).
// Flat-priced funds match several dates and don't vote; on a normal day about
// 85–90% of funds vote, so fewer than half means the returns and prices don't
// line up.
export const MIN_VOTE_SHARE = 0.5;

// At least 95% of the voters must name the same date. On a normal day every
// voter agrees; a split vote means TEFAS's returns follow some other method.
export const MIN_AGREEMENT = 0.95;

// And at least this many funds must vote, so a handful of funds can't date it.
export const MIN_VOTERS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

const isPrice = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
const isReturn = (value) => typeof value === "number" && Number.isFinite(value);

// The indexes of the price dates before the last one whose price ratio to the
// last price matches the return r (in percent).
function matchingStarts(prices, r) {
  const last = prices[prices.length - 1];
  const tolerance = MATCH_TOLERANCE * Math.max(1, 1 + r / 100);
  const matches = [];
  for (let i = 0; i < prices.length - 1; i++) {
    if (isPrice(prices[i]) && Math.abs((last / prices[i] - 1) * 100 - r) <= tolerance) matches.push(i);
  }
  return matches;
}

// The period of one horizon, { start, end, days }, or null when it can't be
// dated.
function horizonPeriod(funds, priceDates, horizon) {
  const count = priceDates.length;
  let withReturn = 0;
  let voters = 0;
  const votes = new Map();
  for (const fund of funds) {
    const r = fund?.returns?.[horizon];
    if (!isReturn(r)) continue;
    withReturn++;
    const prices = fund.prices;
    if (!Array.isArray(prices) || prices.length !== count || !isPrice(prices[count - 1])) continue;
    const matches = matchingStarts(prices, r);
    if (matches.length !== 1) continue;
    voters++;
    votes.set(matches[0], (votes.get(matches[0]) ?? 0) + 1);
  }
  if (voters < MIN_VOTERS || voters < withReturn * MIN_VOTE_SHARE) return null;
  let best = -1;
  let bestVotes = 0;
  for (const [index, n] of votes) {
    if (n > bestVotes) [best, bestVotes] = [index, n];
  }
  if (bestVotes < voters * MIN_AGREEMENT) return null;
  const start = priceDates[best];
  const end = priceDates[count - 1];
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS);
  return { start, end, days };
}

// The dates each of DATED_HORIZONS covers in a parsed data file, given its
// funds and priceDates: { "1m": { start, end, days } | null, "3m": ... }. The
// end is the last price date and days counts the calendar days from start to
// end. Every horizon is null when priceDates is missing or invalid, or funds
// isn't a list.
export function returnPeriods(funds, priceDates) {
  const valid = Array.isArray(funds) && priceWindow(priceDates) !== null && priceDates.length > 1;
  return Object.fromEntries(
    DATED_HORIZONS.map((horizon) => [horizon, valid ? horizonPeriod(funds, priceDates, horizon) : null]),
  );
}

const countFormat = new Intl.NumberFormat("en-US");

// The rail's sentence on the periods, e.g. "TEFAS's 1M returns run 2 Nov – 30
// Nov 2026 (28 days) and its 3M returns 31 Aug – 30 Nov 2026. Longer periods
// carry no date."
export function returnPeriodsText(periods) {
  const month = periods?.["1m"];
  const quarter = periods?.["3m"];
  const monthText = month
    ? `1M returns run ${dateRange(month.start, month.end)} (${countFormat.format(month.days)} ${month.days === 1 ? "day" : "days"})`
    : null;
  if (month && quarter) {
    return `TEFAS's ${monthText} and its 3M returns ${dateRange(quarter.start, quarter.end)}. Longer periods carry no date.`;
  }
  if (month) return `TEFAS's ${monthText}. Its other period returns carry no date.`;
  if (quarter) {
    return `TEFAS's 3M returns run ${dateRange(quarter.start, quarter.end)}. Its other period returns carry no date.`;
  }
  return "TEFAS's period returns carry no date.";
}
