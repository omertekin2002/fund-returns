// Whether the data file is stale: a whole Istanbul weekday (Monday to Friday)
// has gone by without a fetch. Data from the last weekday before today still
// counts as fresh (e.g. Friday's data on Saturday, Sunday and Monday), because
// today's update may not have run yet. Public holidays need no calendar: the
// workflow still runs and writes a new fetchedAt on those days.
//
// Whether today's update is late (isLate): the update starts at 10:15 Istanbul
// time every weekday and lands within a minute, so from LATE_AFTER on a
// weekday, data from an earlier day (but not stale) means today's update was
// refused or never started. The stale warning is stronger, so the two never
// apply together.
//
// Whether the prices lag the update (pricesBehind): fetchedAt is the retrieval
// time, not the price date, so an update can be fresh while its last TEFAS
// price is days old.

const TIME_ZONE = "Europe/Istanbul";
const DAY_MS = 24 * 60 * 60 * 1000;

const dateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// The Istanbul calendar date of an instant, as "YYYY-MM-DD"; null if invalid.
export function istanbulDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(dateFormat.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// The most recent weekday strictly before a "YYYY-MM-DD" date: the last day
// whose update should be in by now.
export function previousWeekday(day) {
  let time = Date.parse(`${day}T00:00:00Z`);
  do {
    time -= DAY_MS;
  } while ([0, 6].includes(new Date(time).getUTCDay()));
  return new Date(time).toISOString().slice(0, 10);
}

// True when fetchedAt (an ISO timestamp) is older than the last weekday
// before today in Istanbul. A missing or unparseable fetchedAt is stale.
export function isStale(fetchedAt, now = new Date()) {
  const fetched = typeof fetchedAt === "string" ? istanbulDate(new Date(fetchedAt)) : null;
  if (!fetched) return true;
  const today = istanbulDate(now);
  if (!today) return true;
  return fetched < previousWeekday(today);
}

// The Istanbul time at which the update normally starts, and the time after
// which a weekday's update counts as late: 45 minutes later, which leaves room
// for the run and the Pages cache.
export const UPDATE_TIME = "10:15";
export const LATE_AFTER = "11:00";

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// The Istanbul time of day of a valid instant, as "HH:MM".
function istanbulTime(date) {
  const parts = Object.fromEntries(timeFormat.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.hour}:${parts.minute}`;
}

// True when a "YYYY-MM-DD" date is a Saturday or Sunday.
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

// True when today's update should be in but isn't: today in Istanbul is a
// weekday, it is LATE_AFTER or later there, fetchedAt is from an earlier
// Istanbul day, and the data is not stale. An unreadable fetchedAt is not
// late: it is stale.
export function isLate(fetchedAt, now = new Date()) {
  const fetched = fetchDay(fetchedAt);
  const today = istanbulDate(now);
  if (!fetched || !today || isWeekend(today)) return false;
  if (istanbulTime(now) < LATE_AFTER || fetched >= today) return false;
  return !isStale(fetchedAt, now);
}

const fetchedFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
});

// The note for a late update, e.g. "Today's update hasn't arrived yet: it
// normally lands around 10:15 Istanbul time. These figures are from the update
// on 27 Nov 2026, 10:15.", or null when isLate is false.
export function lateText(fetchedAt, now = new Date()) {
  if (!isLate(fetchedAt, now)) return null;
  return (
    `Today's update hasn't arrived yet: it normally lands around ${UPDATE_TIME} Istanbul time. ` +
    `These figures are from the update on ${fetchedFormat.format(new Date(fetchedAt))}.`
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A "YYYY-MM-DD" string that names a real calendar date.
function isDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// The Istanbul day of an ISO fetchedAt, as "YYYY-MM-DD"; null if unreadable.
function fetchDay(fetchedAt) {
  return typeof fetchedAt === "string" ? istanbulDate(new Date(fetchedAt)) : null;
}

// True when the last price date ("YYYY-MM-DD") is behind the update: earlier
// than the last weekday before the Istanbul day of fetchedAt. Prices from that
// weekday are normal (a holiday, or a run just after midnight), so only two or
// more weekdays of lag count. An unreadable fetchedAt or a missing or invalid
// last price date is not behind: the stale warning and "Price dates unknown"
// already cover those.
export function pricesBehind(fetchedAt, lastPriceDate) {
  const fetched = fetchDay(fetchedAt);
  if (!fetched || !isDate(lastPriceDate)) return false;
  return lastPriceDate < previousWeekday(fetched);
}

// Both days are calendar dates, so they are formatted in UTC.
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });
const formatDay = (day) => dayFormat.format(new Date(`${day}T00:00:00Z`));

// The warning for prices behind the update, e.g. "TEFAS prices end on 20 Nov
// 2026, before this update on 27 Nov 2026: the Sharpe ratios and 4-week price
// lines stop at that day.", or null when pricesBehind is false. TEFAS gives
// no date for the period returns; the rail dates the 1M and 3M ones from the
// prices (see returnperiod.js), so the warning doesn't repeat them.
export function pricesBehindText(fetchedAt, lastPriceDate) {
  if (!pricesBehind(fetchedAt, lastPriceDate)) return null;
  return (
    `TEFAS prices end on ${formatDay(lastPriceDate)}, before this update on ${formatDay(fetchDay(fetchedAt))}: ` +
    "the Sharpe ratios and 4-week price lines stop at that day."
  );
}

// The update time as the banner shows it, e.g. "27 Nov 2026, 10:15"; null
// when fetchedAt is missing or unreadable.
function formatFetched(fetchedAt) {
  const date = new Date(fetchedAt);
  if (typeof fetchedAt !== "string" || Number.isNaN(date.getTime())) return null;
  return fetchedFormat.format(date);
}

// What the page says about how current the data is at `now`, for an update
// fetched at fetchedAt whose last TEFAS price date is lastPriceDate:
// - status: the sentences added to the summary under the table, each with a
//   leading space, or "" when all is well;
// - warning: the line above the table, or null when there is nothing to warn
//   about.
// A stale or late update and lagging prices are separate problems, so when
// both apply both are said, the update one first. Stale and late never apply
// together. The page works this out at load, and again when it comes back
// into view (see refresh.js), so the two can't drift.
export function freshnessNotes(fetchedAt, lastPriceDate, now = new Date()) {
  const stale = isStale(fetchedAt, now);
  const late = lateText(fetchedAt, now);
  const behind = pricesBehindText(fetchedAt, lastPriceDate);
  const status =
    (stale ? " The latest daily update is missing, so these figures may be out of date." : "") +
    (late ? " Today's update hasn't arrived yet, so these figures are from an earlier day." : "") +
    (behind
      ? " The latest TEFAS prices are older than this update, so the Sharpe ratios and price lines stop at an earlier day."
      : "");
  const warnings = [];
  if (stale) {
    const fetched = formatFetched(fetchedAt);
    warnings.push(
      fetched
        ? `Data may be out of date: last updated ${fetched} Istanbul time. The daily update has not run since.`
        : "Data may be out of date: the time of the last update is unknown.",
    );
  }
  if (late) warnings.push(late);
  if (behind) warnings.push(behind);
  return { status, warning: warnings.length > 0 ? warnings.join(" ") : null };
}
