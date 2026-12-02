// Which funds entered or left the passing list since the previous update.
// data/previous.json is the last earlier price day's data/funds.json (kept
// by scripts/fetch_funds.py, which leaves it alone on TEFAS holidays); both
// are classified with the same rules.
import { exclusionReason } from "./filter.js";
import { riskFreeReturns, sharpePeriod, sharpeRatio } from "./sharpe.js";

// Adds each fund's 6-month Sharpe ratio, its exclusion reason (null if it
// passes every rule) and, when the ratio is based on clearly less than six
// months of prices, that shorter period as sharpeShort ({ returns, of,
// months }, see sharpePeriod; otherwise null) to the funds of a data file.
export function classifyFunds(funds) {
  const riskFree = riskFreeReturns(funds);
  return funds.map((raw) => {
    const fund = { ...raw, sharpe: sharpeRatio(raw.prices, riskFree) };
    const { short, ...period } = sharpePeriod(raw.prices, riskFree);
    const sharpeShort = fund.sharpe !== null && short ? period : null;
    return { ...fund, sharpeShort, reason: exclusionReason(fund) };
  });
}

// Compares two classified fund lists. A fund entered if it passes now and
// didn't pass before (including funds new to the data); it left if it passed
// before and doesn't pass now (including funds gone from the data, which are
// also listed in "gone"). Each list holds sorted fund codes.
export function membershipChanges(current, previous) {
  const passingCodes = (funds) => new Set(funds.filter((f) => !f.reason).map((f) => f.code));
  const passesNow = passingCodes(current);
  const passedBefore = passingCodes(previous);
  const inData = new Set(current.map((f) => f.code));
  const sorted = (codes) => [...codes].sort((a, b) => a.localeCompare(b, "tr"));
  const entered = sorted([...passesNow].filter((code) => !passedBefore.has(code)));
  const left = sorted([...passedBefore].filter((code) => !passesNow.has(code)));
  return { entered, left, gone: left.filter((code) => !inData.has(code)) };
}

const countFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Istanbul", dateStyle: "medium" });

const funds = (n) => `${countFormat.format(n)} ${n === 1 ? "fund" : "funds"}`;

// The day of the previous update fetched at previousFetchedAt (an ISO
// timestamp) in Istanbul time, e.g. "27 Oct 2026", or null when the time is
// missing or invalid.
export function previousDate(previousFetchedAt) {
  const day = typeof previousFetchedAt === "string" && /^(\d{4}-\d{2}-\d{2})T/.exec(previousFetchedAt)?.[1];
  if (!day) return null;
  // Date parsing normalizes impossible days (e.g. 30 February); reject them
  // before converting the timestamp to Istanbul time, which can change its day.
  const calendarDate = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) return null;
  const date = new Date(previousFetchedAt);
  if (Number.isNaN(date.getTime())) return null;
  return dateFormat.format(date);
}

// The one-line summary of the changes since the previous update fetched at
// previousFetchedAt (an ISO timestamp), as a list of parts: plain text, and
// { text, changed } for the counts of funds that entered or left (changed is
// "entered" or "left"), which the page turns into links to those funds. Zero
// counts are plain text. A link counts only the funds it shows, so funds that
// left and are no longer in the data (which have no row) are counted and
// listed by code after it. Joined, e.g. "Since 27 Oct 2026: 3 funds entered,
// 2 left the passing list. 1 more fund left the passing list and is no longer
// in the data: OLD."
export function changesSummaryParts({ entered, left, gone }, previousFetchedAt) {
  const date = previousDate(previousFetchedAt);
  const since = date ? `Since ${date}` : "Since the previous update";
  const listed = left.filter((code) => !gone.includes(code));
  const goneText = (more) =>
    `${countFormat.format(gone.length)}${more} ${gone.length === 1 ? "fund" : "funds"} left the passing list and ` +
    `${gone.length === 1 ? "is" : "are"} no longer in the data: ${gone.join(", ")}.`;
  if (entered.length === 0 && listed.length === 0) {
    return [`${since}: ${gone.length > 0 ? goneText("") : "no fund entered or left the passing list."}`];
  }
  let parts;
  if (listed.length === 0) {
    parts = [`${since}: `, { text: `${funds(entered.length)} entered`, changed: "entered" }, " the passing list."];
  } else if (entered.length === 0) {
    parts = [`${since}: `, { text: `${funds(listed.length)} left`, changed: "left" }, " the passing list."];
  } else {
    parts = [
      `${since}: `,
      { text: `${funds(entered.length)} entered`, changed: "entered" },
      ", ",
      { text: `${countFormat.format(listed.length)} left`, changed: "left" },
      " the passing list.",
    ];
  }
  if (gone.length > 0) parts.push(` ${goneText(" more")}`);
  return parts;
}

// The summary above as one string.
export function changesSummary(changes, previousFetchedAt) {
  return changesSummaryParts(changes, previousFetchedAt)
    .map((part) => (typeof part === "string" ? part : part.text))
    .join("");
}

// TEFAS's 1M period changes length when the earlier month's day falls on a
// weekend or holiday (31 days on one day, 28 the next), and every fund's 1M
// return with it. A 1-day change is normal calendar drift; 2 or more days
// (about 0.2 points at 3% a month, the size of the 1M rule's margin) can
// move funds across the rule though their prices didn't, so the summary says
// so from this difference on.
export const PERIOD_CHANGE_DAYS = 2;

// "28 days", or with a word before the unit, "3 fewer days" or "1 more day".
const days = (n, word = "") => `${countFormat.format(n)}${word ? ` ${word}` : ""} ${n === 1 ? "day" : "days"}`;

// The sentence after the summary when TEFAS's 1M period is PERIOD_CHANGE_DAYS
// or more days shorter or longer than at the previous update fetched at
// previousFetchedAt, given both updates' returnPeriods (see returnperiod.js),
// e.g. "TEFAS's 1M returns now cover 28 days against 31 on 27 Nov 2026, so
// they span 3 fewer days." Null when either 1M period isn't dated or the
// lengths differ by less than minDays.
export function periodChangeText(currentPeriods, previousPeriods, previousFetchedAt, minDays = PERIOD_CHANGE_DAYS) {
  const now = currentPeriods?.["1m"]?.days;
  const before = previousPeriods?.["1m"]?.days;
  if (!Number.isInteger(now) || !Number.isInteger(before)) return null;
  const difference = now - before;
  if (Math.abs(difference) < minDays) return null;
  const date = previousDate(previousFetchedAt);
  const then = date ? `on ${date}` : "at the previous update";
  return (
    `TEFAS's 1M returns now cover ${days(now)} against ${countFormat.format(before)} ${then}, ` +
    `so they span ${days(Math.abs(difference), difference < 0 ? "fewer" : "more")}.`
  );
}
