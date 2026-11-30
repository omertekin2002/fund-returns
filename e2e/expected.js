// The numbers the page should show, worked out from the data the specs serve
// with the same modules site/app.js uses, so the specs keep passing when the
// daily update changes the counts.
import { existsSync, readFileSync } from "node:fs";
import { changesSummary, classifyFunds, membershipChanges, periodChangeText } from "../site/changes.js";
import { dataCoverage } from "../site/coverage.js";
import { RULES } from "../site/filter.js";
import { returnPeriods } from "../site/returnperiod.js";
import { RISK_FREE_UMBRELLA } from "../site/sharpe.js";
import { recentCount, recentPrices, sparkline } from "../site/sparkline.js";
import { withPassingFunds, withSizes } from "../tests/fund-fixtures.mjs";

// The committed data/funds.json, as the daily update left it.
export const committedData = JSON.parse(readFileSync(new URL("../site/data/funds.json", import.meta.url), "utf8"));

// The data every spec serves as data/funds.json (see fixtures.js): the
// committed data with a few more funds made to pass (forcedCodes), so the
// specs have passing and excluded funds to check however many funds pass on
// the committed day, even none, and with known sizes (see withSizes).
export const { data, codes: forcedCodes } = withPassingFunds(withSizes(committedData));

export const funds = classifyFunds(data.funds);

// The committed previous update (data/previous.json), or null before the
// first daily update has kept one.
const previousUrl = new URL("../site/data/previous.json", import.meta.url);
export const committedPrevious = existsSync(previousUrl) ? JSON.parse(readFileSync(previousUrl, "utf8")) : null;

// Whether each fund has a 4-week price line (at least two valid prices), by code.
export const trendDays = recentCount(data.priceDates);
export const hasTrend = new Map(
  funds.map((f) => [f.code, sparkline(recentPrices(f.prices, trendDays), trendDays) !== null]),
);

// The price window and the counts of funds without a 1M return, a Sharpe
// ratio or a risk level, over every fund.
export const coverage = dataCoverage(data, funds);

// The dates TEFAS's 1M and 3M returns cover, worked out from the served
// data's prices.
export const periods = returnPeriods(data.funds, data.priceDates);

export const passing = funds.filter((f) => !f.reason);
export const excluded = funds.filter((f) => f.reason);

// Excluded funds per rule, in the order of the rule cards.
export const ruleCounts = RULES.map((rule) => excluded.filter((f) => f.reason.rule === rule.id).length);

// Counts as the page formats them, e.g. "1,071".
export const formatCount = (n) => new Intl.NumberFormat("en-US").format(n);

// Lower-case with Turkish rules, as the page's search does.
export const normalize = (text) => text.toLocaleLowerCase("tr-TR");

// The fund types in the data, in the order of the type filter's options.
export const umbrellas = [...new Set(funds.map((f) => f.umbrella).filter(Boolean))].sort((a, b) =>
  a.localeCompare(b, "tr"),
);

// The funds the type and risk filters leave ("" means no filter), as
// { all, passing, excluded }.
export function filtered({ type = "", risk = "" } = {}) {
  const all = funds.filter((f) => (!type || f.umbrella === type) && (!risk || f.risk === Number(risk)));
  return { all, passing: all.filter((f) => !f.reason), excluded: all.filter((f) => f.reason) };
}

// A previous.json for the change specs: the committed data a day earlier,
// with known changes. Two passing funds failed the 1M rule then (so they
// entered), two excluded funds had a passing fund's returns and prices then
// (so they left), a passing fund no longer in the data (so it left and is
// gone), and another passing fund was not in the data yet (so it entered by
// appearing). Money market funds are left alone so the risk-free return is the
// same. The expected changes are worked out with changes.js, as the page does.
// With `leftLast`, the two funds that left are the excluded funds with the
// lowest (or no) 1M return, so they sort last in the All view's default order
// (1M, highest first, missing last), far past its first ROW_LIMIT rows, as
// on a day when the funds that left fell hard.
export function previousData({ leftLast = false } = {}) {
  const enteredCodes = passing.slice(0, 2).map((f) => f.code);
  const candidates = excluded.filter((f) => f.umbrella !== RISK_FREE_UMBRELLA);
  const oneMonth = (f) => f.returns?.["1m"] ?? -Infinity;
  const leftCodes = (leftLast ? [...candidates].sort((a, b) => oneMonth(a) - oneMonth(b)) : candidates)
    .slice(0, 2)
    .map((f) => f.code);
  const donor = data.funds.find((f) => f.code === passing.find((p) => p.umbrella !== RISK_FREE_UMBRELLA).code);
  const goneFund = { ...donor, code: "ZZGONE", name: "GONE FUND" };
  const newCode = passing.find(
    (f) => f.umbrella !== RISK_FREE_UMBRELLA && f.code !== donor.code && !enteredCodes.includes(f.code),
  ).code;
  const previousFunds = data.funds
    .filter((raw) => raw.code !== newCode)
    .map((raw) => {
      if (enteredCodes.includes(raw.code)) return { ...raw, returns: { ...raw.returns, "1m": 0 } };
      if (leftCodes.includes(raw.code)) return { ...raw, returns: donor.returns, prices: donor.prices };
      return raw;
    });
  const previous = {
    ...data,
    fetchedAt: new Date(new Date(data.fetchedAt).getTime() - 24 * 60 * 60 * 1000).toISOString(),
    funds: [...previousFunds, goneFund],
  };
  const changes = membershipChanges(funds, classifyFunds(previous.funds));
  return { previous, changes, enteredCodes, leftCodes, goneCode: goneFund.code, newCode };
}

// The change summary the page shows when it serves fundsData and the previous
// update `previous` (a parsed previous.json) has the given changes: the
// counts, then the sentence on TEFAS's 1M period when its length changed by
// 2 days or more (see periodChangeText).
export function expectedSummary(fundsData, previous, changes) {
  const periodChange = periodChangeText(
    returnPeriods(fundsData.funds, fundsData.priceDates),
    returnPeriods(previous.funds, previous.priceDates),
    previous.fetchedAt,
  );
  return changesSummary(changes, previous.fetchedAt) + (periodChange ? ` ${periodChange}` : "");
}

// `previous` with every fund's 1M return worked out from its prices from the
// first price date at least `days` calendar days before the last one, rounded
// as TEFAS rounds it, so the previous update's 1M period is that much longer
// than the served data's (normally 28 to 31 days). Funds without a price on
// either date lose their 1M return. The changes are worked out again, as the
// page does.
export function withLongPeriod(previous, days = 40) {
  const dates = previous.priceDates;
  const end = Date.parse(`${dates.at(-1)}T00:00:00Z`);
  const start = dates.findLastIndex((date) => end - Date.parse(`${date}T00:00:00Z`) >= days * 24 * 60 * 60 * 1000);
  const isPrice = (value) => typeof value === "number" && value > 0;
  const longer = {
    ...previous,
    funds: previous.funds.map((raw) => {
      const first = raw.prices?.[start];
      const last = raw.prices?.at(-1);
      const r = isPrice(first) && isPrice(last) ? Math.round((last / first - 1) * 1e6) / 1e4 : null;
      return { ...raw, returns: { ...raw.returns, "1m": r } };
    }),
  };
  return { previous: longer, changes: membershipChanges(funds, classifyFunds(longer.funds)) };
}

// The data with its fetchedAt moved to 10:15 Istanbul time on `day`
// ("YYYY-MM-DD"), so its prices end that many days before the update.
export const fetchedOn = (fundsData, day) => ({
  ...fundsData,
  fetchedAt: new Date(`${day}T10:15:00+03:00`).toISOString(),
});

// The calendar day `days` days after a "YYYY-MM-DD" day; with weekdays, the
// `days`-th weekday after it.
export function daysAfter(day, days, { weekdays = false } = {}) {
  let time = Date.parse(`${day}T00:00:00Z`);
  for (let left = days; left > 0; ) {
    time += 24 * 60 * 60 * 1000;
    if (!weekdays || ![0, 6].includes(new Date(time).getUTCDay())) left -= 1;
  }
  return new Date(time).toISOString().slice(0, 10);
}
