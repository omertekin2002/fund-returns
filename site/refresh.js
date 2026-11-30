// When a page left open comes back into view (a phone restoring a tab from
// the tab switcher, a home-screen icon or the back/forward cache), app.js
// checks the edition again: it fetches data/funds.json and reloads the page
// if a newer edition is out, or else works out the warnings again for the
// current time. These are the two decisions it makes.

// The least time between two checks, counted from the page load or the last
// check, so switching tabs back and forth costs no request.
export const RECHECK_AFTER_MS = 10 * 60 * 1000;

// True when a check is due at `now` (milliseconds since the epoch), given the
// time of the last load or check. With no valid last time it is due; a clock
// that went back since makes it due too, since the time since then is unknown.
export function shouldRecheck(lastCheck, now) {
  if (!Number.isFinite(lastCheck)) return true;
  const elapsed = now - lastCheck;
  return elapsed < 0 || elapsed >= RECHECK_AFTER_MS;
}

// True when the served data file is another edition than the one on screen:
// its fetchedAt is a string that differs from the shown one (null when the
// page shows no edition, or one without a fetch time). A served file without
// a fetchedAt string is not taken as newer, so it can't cause a reload on
// every check.
export function isNewEdition(shownFetchedAt, servedFetchedAt) {
  return typeof servedFetchedAt === "string" && servedFetchedAt !== shownFetchedAt;
}
