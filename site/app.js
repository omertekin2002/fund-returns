import { changesSummaryParts, classifyFunds, membershipChanges, periodChangeText } from "./changes.js";
import { COLUMNS, columnsFor, PHONE_QUERY } from "./columns.js";
import { coverageText, dataCoverage, priceWindowText } from "./coverage.js";
import { csvColumns, csvFileName, toCsv } from "./csv.js";
import { emptyMessage, inView } from "./empty.js";
import { RULES } from "./filter.js";
import { freshnessNotes } from "./freshness.js";
import { isNewEdition, shouldRecheck } from "./refresh.js";
import { returnPeriods, returnPeriodsText } from "./returnperiod.js";
import { cappedText, ROW_LIMIT, showAllText, visibleRows } from "./rowlimit.js";
import { ruleCounts, ruleCountsNote, ruleCountText } from "./rulecounts.js";
import { formatSize } from "./size.js";
import { HEIGHT, polylinePoints, recentCount, recentPrices, sparkline, sparklineLabel, WIDTH } from "./sparkline.js";
import { canSortBy, DEFAULT_STATE, parseState, serializeState } from "./urlstate.js";

// View, sort, search and filters start from the page URL, so links can be shared.
const state = {
  funds: [],
  // The data file's fetch time (ISO), which dates the CSV file name and tells
  // a re-check whether a newer edition is out.
  fetchedAt: null,
  // What the warnings are worked out from, once the data has loaded: the
  // summary's opening sentences and the last TEFAS price date.
  freshness: null,
  // The dates TEFAS's 1M and 3M returns cover (see returnperiod.js), once the
  // data has loaded, for the rail and the change summary.
  periods: null,
  // When the page last loaded or checked data/funds.json (Date.now()), for
  // the re-check throttle (see refresh.js).
  lastCheck: null,
  // Codes of the funds that entered or left the passing list since the
  // previous update; empty until data/previous.json has loaded.
  entered: new Set(),
  left: new Set(),
  // Whether those changes have loaded. Until then a change filter from the
  // URL (state.changed) is kept but not applied, and its select is hidden.
  changesLoaded: false,
  // Whether the reader pressed Show all, so the Excluded and All views build
  // every row instead of the first ROW_LIMIT. Kept through sorting, search and
  // filters, reset when the view changes, and never written to the URL, so a
  // shared or reloaded link always opens fast.
  showAll: false,
  ...parseState(location.search),
};

const els = {
  status: document.getElementById("status"),
  sticker: document.getElementById("pass-sticker"),
  updated: document.getElementById("updated"),
  priceDates: document.getElementById("price-dates"),
  coverage: document.getElementById("coverage"),
  stale: document.getElementById("stale"),
  changes: document.getElementById("changes"),
  rules: document.getElementById("rules"),
  rulesNote: document.getElementById("rules-note"),
  headerRow: document.getElementById("header-row"),
  body: document.querySelector("#funds tbody"),
  empty: document.getElementById("empty"),
  emptyMessage: document.getElementById("empty-message"),
  clearFilters: document.getElementById("clear-filters"),
  moreRows: document.getElementById("more-rows"),
  moreRowsMessage: document.getElementById("more-rows-message"),
  showAll: document.getElementById("show-all"),
  search: document.getElementById("search"),
  download: document.getElementById("download-csv"),
  typeFilter: document.getElementById("type-filter"),
  riskFilter: document.getElementById("risk-filter"),
  changeFilter: document.getElementById("change-filter"),
  viewButtons: document.querySelectorAll("[data-view]"),
};

const SVG_NS = "http://www.w3.org/2000/svg";

const countFormat = new Intl.NumberFormat("en-US");
const numberFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatReturn(value) {
  if (value === null || value === undefined) return "—";
  return `${numberFormat.format(value)}%`;
}

function formatRatio(value) {
  if (value === null || value === undefined) return "—";
  return numberFormat.format(value);
}

// Null when the time is missing or unparseable.
function formatFetchedAt(iso) {
  const date = new Date(iso);
  if (typeof iso !== "string" || Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Istanbul",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

// Lower-case with Turkish rules so "İ"/"I" match "i"/"ı" typed in search.
const normalize = (text) => text.toLocaleLowerCase("tr-TR");

// Phones lead with the rule numbers after the code (see columns.js). The
// header and the rows are built in that order, so what is seen, tabbed through
// and read out by a screen reader all agree.
const phone = matchMedia(PHONE_QUERY);

function visibleColumns() {
  return columnsFor(state.view, { phone: phone.matches });
}

// The rule cards count every fund, so they don't follow the view, filters or
// search.
function renderRules() {
  const counts = ruleCounts(state.funds);
  els.rulesNote.textContent = ruleCountsNote(state.funds.filter((f) => f.reason).length);
  els.rulesNote.hidden = false;
  els.rules.replaceChildren(
    ...RULES.map((rule, index) => {
      const li = document.createElement("li");
      li.className = "ribbon";
      const title = document.createElement("div");
      title.className = "ribbon-title";
      title.textContent = `Rule ${index + 1} · ${rule.title}`;
      const body = document.createElement("div");
      body.className = `ribbon-body rule-${rule.id}`;
      const count = document.createElement("strong");
      count.textContent = ruleCountText(counts[rule.id] ?? 0);
      body.append(`${rule.text} `, count);
      li.append(title, body);
      return li;
    }),
  );
}

function renderHeader() {
  els.headerRow.replaceChildren(
    ...visibleColumns().map((col) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.className = `col-${col.type} col-${col.key}`;
      th.dataset.key = col.key;
      if (col.sortable === false) {
        // A plain label: no sort button and no aria-sort.
        const label = document.createElement("span");
        label.textContent = col.label;
        if (col.title) label.title = col.title;
        th.append(label);
        return th;
      }
      const sorted = state.sortKey === col.key;
      th.setAttribute("aria-sort", sorted ? (state.sortDir === "asc" ? "ascending" : "descending") : "none");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = col.label;
      if (col.title) button.title = col.title;
      if (sorted) button.dataset.dir = state.sortDir;
      button.addEventListener("click", () => {
        if (state.sortKey === col.key) {
          state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        } else {
          state.sortKey = col.key;
          state.sortDir = col.type === "text" ? "asc" : "desc";
        }
        render();
      });
      th.append(button);
      return th;
    }),
  );
}

function compare(a, b, col) {
  const va = col.value(a);
  const vb = col.value(b);
  const missingA = va === null || va === undefined || va === "";
  const missingB = vb === null || vb === undefined || vb === "";
  // Missing values always sort last, whatever the direction.
  if (missingA || missingB) return missingA === missingB ? 0 : missingA ? 1 : -1;
  const result = col.type === "text" ? va.localeCompare(vb, "tr") : va - vb;
  return state.sortDir === "asc" ? result : -result;
}

// Funds of the chosen type and risk level, and once the changes have loaded,
// of the chosen change. A risk filter never matches funds with no risk level.
function filteredFunds() {
  const changed = state.changesLoaded && state.changed ? state[state.changed] : null;
  return state.funds
    .filter((f) => !state.type || f.umbrella === state.type)
    .filter((f) => !state.risk || f.risk === Number(state.risk))
    .filter((f) => !changed || changed.has(f.code));
}

function selectedFunds() {
  const query = normalize(state.query.trim());
  const col = COLUMNS.find((c) => c.key === state.sortKey);
  return filteredFunds()
    .filter((f) => inView(state.view, f))
    .filter((f) => !query || f.searchText.includes(query))
    .sort((a, b) => compare(a, b, col) || a.code.localeCompare(b.code));
}

function badge(text, title) {
  const span = document.createElement("span");
  span.className = `badge badge-${text.toLowerCase()}`;
  span.textContent = text;
  span.title = title;
  return span;
}

// The note before a Sharpe ratio based on clearly less than six months of
// prices, e.g. "3 MO" for about three months of daily returns.
function shortPeriodBadge({ returns, of, months }) {
  const span = document.createElement("span");
  span.className = "sharpe-note";
  span.textContent = `${months} MO`;
  span.title =
    `Based on about ${months} ${months === 1 ? "month" : "months"} of prices ` +
    `(${returns} of ${of} daily returns), not the full 6 months`;
  return span;
}

// The fund's 4-week price line as an inline SVG, from the points worked out
// when the data loaded.
function sparklineSvg(trend) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "sparkline");
  svg.setAttribute("viewBox", `0 0 ${WIDTH} ${HEIGHT}`);
  svg.setAttribute("width", String(WIDTH));
  svg.setAttribute("height", String(HEIGHT));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", trend.label);
  for (const points of trend.points) {
    const line = document.createElementNS(SVG_NS, "polyline");
    line.setAttribute("points", points);
    svg.append(line);
  }
  return svg;
}

// Builds the rows for the view's first ROW_LIMIT funds in the Excluded and
// All views (every fund once the reader pressed Show all, and always in the
// Passing view). The counts, the empty message and the CSV still use every
// selected fund.
function renderBody() {
  const columns = visibleColumns();
  const funds = selectedFunds();
  const { shown, hidden } = visibleRows(state.view, funds, state.showAll);
  const rows = shown.map((fund) => {
    const tr = document.createElement("tr");
    for (const col of columns) {
      const td = document.createElement("td");
      td.className = `col-${col.type} col-${col.key}`;
      const value = col.value(fund);
      if (col.key === "code") {
        const link = document.createElement("a");
        link.href = `https://www.tefas.gov.tr/tr/fon-detayli-analiz/${encodeURIComponent(fund.code)}`;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = fund.code;
        td.append(link);
        // Funds that entered are passing and funds that left are excluded, so
        // each badge only shows in the views that list that fund.
        if (state.entered.has(fund.code)) {
          td.append(" ", badge("NEW", "Entered the passing list since the previous update"));
        }
        if (state.left.has(fund.code)) {
          td.append(" ", badge("LEFT", "Left the passing list since the previous update"));
        }
      } else if (col.type === "return") {
        td.textContent = formatReturn(value);
      } else if (col.type === "size") {
        td.textContent = formatSize(value);
      } else if (col.type === "ratio") {
        if (col.key === "sharpe" && fund.sharpeShort) td.append(shortPeriodBadge(fund.sharpeShort), " ");
        td.append(formatRatio(value));
      } else if (col.type === "sparkline") {
        if (value) td.append(sparklineSvg(value));
        else td.textContent = "—";
      } else if (col.key === "reason" && fund.reason) {
        // Tinted with the colour of the rule's card above the table.
        td.classList.add(`rule-${fund.reason.rule}`);
        td.textContent = value;
      } else {
        td.textContent = value ?? "—";
      }
      tr.append(td);
    }
    return tr;
  });
  els.body.replaceChildren(...rows);
  renderEmpty(funds.length === 0);
  renderMoreRows(shown.length, funds.length, hidden > 0);
  // Nothing to download while no fund matches.
  els.download.disabled = funds.length === 0;
}

// Under an empty table, says why it is empty: the view lists no fund at all
// in the data, or the filters and search it names leave none, with a button
// that clears them. Set with textContent, so no text from the data or the
// search is read as HTML.
function renderEmpty(isEmpty) {
  els.empty.hidden = !isEmpty;
  if (!isEmpty) return;
  const { text, reset } = emptyMessage(state, state.funds);
  els.emptyMessage.textContent = text;
  els.clearFilters.hidden = !reset;
}

// Under a capped table, says how many rows it shows of how many, with a
// button that shows them all. Set with textContent.
function renderMoreRows(shown, total, isCapped) {
  els.moreRows.hidden = !isCapped;
  if (!isCapped) return;
  els.moreRowsMessage.textContent = cappedText(shown, total);
  els.showAll.textContent = showAllText(total);
}

// Shows every row. The button disappears with the cap line, so focus moves to
// the code link of the first newly shown row, where the reader carries on.
function showAllRows() {
  state.showAll = true;
  renderBody();
  els.body.rows[ROW_LIMIT]?.querySelector("td.col-code a")?.focus();
}

// Clears the type, risk and change filters and the search, keeping the view
// and the sort. The button disappears with the empty message, so focus moves
// to the search box.
function clearFilters() {
  Object.assign(state, { type: "", risk: "", changed: "", query: "" });
  els.typeFilter.value = state.type;
  els.riskFilter.value = state.risk;
  els.changeFilter.value = state.changed;
  els.search.value = state.query;
  render();
  els.search.focus();
}

// Downloads every fund the view, filters and search select, in table order, as
// a CSV file, including rows the table doesn't show yet.
function downloadCsv() {
  const funds = selectedFunds();
  if (funds.length === 0) return;
  const blob = new Blob([toCsv(funds, csvColumns(state.view))], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = csvFileName(state.view, state.fetchedAt);
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked a moment later, once the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The view counts follow the type, risk and change filters but not the search.
function renderCounts() {
  const funds = filteredFunds();
  const passing = funds.filter((f) => !f.reason).length;
  const counts = { passing, excluded: funds.length - passing, all: funds.length };
  for (const el of document.querySelectorAll("[data-count]")) {
    el.textContent = countFormat.format(counts[el.dataset.count]);
  }
  for (const button of els.viewButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
  }
}

// The view that lists the funds of a change: funds that entered all pass and
// funds that left are all excluded.
const CHANGE_VIEWS = { entered: "passing", left: "excluded" };

// The state s in another view, dropping a sort that view can't use. A new
// view starts capped again (see rowlimit.js).
function withView(s, view) {
  const next = { ...s, view };
  if (view !== s.view) next.showAll = false;
  if (!canSortBy(view, next.sortKey)) {
    next.sortKey = DEFAULT_STATE.sortKey;
    next.sortDir = DEFAULT_STATE.sortDir;
  }
  return next;
}

// The state a link in the changes summary selects: the funds that entered
// (in the Passing view) or left (in the Excluded view), keeping the sort where
// the view allows it. It clears the type and risk filters and the search, so
// the table shows as many funds as the link's count.
function changeState(changed) {
  return withView({ ...state, changed, type: "", risk: "", query: "" }, CHANGE_VIEWS[changed]);
}

// Keeps the view, sort, search and filters in the URL without adding history
// entries, and the changes summary's links in step with them.
function updateUrl() {
  const url = `${location.pathname}${serializeState(state)}${location.hash}`;
  history.replaceState(history.state, "", url);
  for (const link of els.changes.querySelectorAll("a[data-changed]")) {
    link.href = `${location.pathname}${serializeState(changeState(link.dataset.changed))}`;
  }
}

function render() {
  renderCounts();
  renderHeader();
  renderBody();
  updateUrl();
}

// The fund's price line over the file's last `days` price dates, ready to draw
// ({ points, label }), or null with fewer than two prices in them.
function trendOf(prices, days) {
  const line = sparkline(recentPrices(prices, days), days);
  if (!line) return null;
  return { points: line.segments.map(polylinePoints), label: sparklineLabel(line.change) };
}

// When a header button gets focus while the table is scrolled sideways, moves
// it clear of the pinned Code column, and fully into view when it fits.
// Browsers leave a partly visible element where it is, which here could be
// under the pinned column with its label hidden.
function revealFocusedHeader(event) {
  const button = event.target;
  const pinned = els.headerRow.querySelector("th.col-code");
  if (!(button instanceof HTMLButtonElement) || !pinned || pinned.contains(button)) return;
  const wrap = els.headerRow.closest(".table-wrap");
  const box = button.getBoundingClientRect();
  const left = pinned.getBoundingClientRect().right;
  const right = wrap.getBoundingClientRect().left + wrap.clientLeft + wrap.clientWidth;
  if (box.left < left) wrap.scrollLeft -= left - box.left;
  else if (box.right > right) wrap.scrollLeft += Math.min(box.right - right, box.left - left);
}

async function init() {
  els.search.value = state.query;
  els.search.addEventListener("input", () => {
    state.query = els.search.value;
    renderBody();
    updateUrl();
  });
  for (const button of els.viewButtons) {
    button.addEventListener("click", () => {
      Object.assign(state, withView(state, button.dataset.view));
      render();
    });
  }
  els.riskFilter.value = state.risk;
  els.download.addEventListener("click", downloadCsv);
  els.clearFilters.addEventListener("click", clearFilters);
  els.showAll.addEventListener("click", showAllRows);
  els.headerRow.addEventListener("focusin", revealFocusedHeader);
  // Crossing the phone breakpoint (e.g. rotating a phone) rebuilds the table
  // in the other order, keeping the view, filters, search, sort and Show all,
  // and focus on a header button that had it. Nothing to rebuild before the
  // table's first render.
  phone.addEventListener("change", () => {
    if (!els.headerRow.hasChildNodes()) return;
    const focusedKey = els.headerRow.contains(document.activeElement)
      ? document.activeElement.closest("th").dataset.key
      : null;
    renderHeader();
    renderBody();
    if (focusedKey) els.headerRow.querySelector(`th[data-key="${focusedKey}"] button`)?.focus();
  });
  for (const [key, select] of [
    ["type", els.typeFilter],
    ["risk", els.riskFilter],
    ["changed", els.changeFilter],
  ]) {
    select.addEventListener("change", () => {
      state[key] = select.value;
      // The Passing or Excluded view would list none of a change's funds, so
      // a change switches to the view that lists them. The All view lists both.
      if (key === "changed" && state.changed && state.view !== "all") {
        Object.assign(state, withView(state, CHANGE_VIEWS[state.changed]));
      }
      render();
    });
  }

  // A page left open for days (a phone keeps tabs alive) checks the edition
  // again when it comes back into view, or back from the back/forward cache.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") recheck();
  });
  addEventListener("pageshow", (event) => {
    if (event.persisted) recheck();
  });

  try {
    state.lastCheck = Date.now();
    const response = await fetch("data/funds.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const days = recentCount(data.priceDates);
    state.fetchedAt = data.fetchedAt;
    state.funds = classifyFunds(data.funds).map((fund) => ({
      ...fund,
      searchText: normalize(`${fund.code} ${fund.name} ${fund.umbrella}`),
      // Worked out once here, not on every render, so the All view stays fast.
      trend: trendOf(fund.prices, days),
    }));
    // The type options are the umbrellas in the data; a type from the URL that
    // matches none of them is dropped.
    const umbrellas = [...new Set(state.funds.map((f) => f.umbrella).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, "tr"),
    );
    els.typeFilter.append(
      ...umbrellas.map((umbrella) => {
        const option = document.createElement("option");
        option.value = umbrella;
        option.textContent = umbrella;
        return option;
      }),
    );
    if (!umbrellas.includes(state.type)) state.type = "";
    els.typeFilter.value = state.type;
    const passing = state.funds.filter((f) => !f.reason).length;
    els.sticker.textContent = `${countFormat.format(passing)} funds pass`;
    const fetchedAt = formatFetchedAt(data.fetchedAt);
    els.updated.textContent = fetchedAt ? `Updated ${fetchedAt}` : "Update time unknown";
    els.updated.title = "Istanbul time";
    // Counted over every fund, so they don't follow the view, filters or search.
    const coverage = dataCoverage(data, state.funds);
    els.priceDates.textContent = priceWindowText(coverage.window);
    els.priceDates.title = "The first and last day with TEFAS prices in the data";
    // The dates TEFAS's 1M and 3M returns cover, worked out from the prices.
    state.periods = returnPeriods(data.funds, data.priceDates);
    els.coverage.textContent = `${returnPeriodsText(state.periods)} ${coverageText(coverage.counts)}`;
    els.coverage.hidden = false;
    state.freshness = {
      summary:
        `Every weekday morning around 10:15 Istanbul time, all ${countFormat.format(state.funds.length)} ` +
        "funds traded on TEFAS are checked against six rules. " +
        `${countFormat.format(passing)} pass all six and are listed above.`,
      lastPriceDate: coverage.window?.last,
    };
    renderFreshness();
  } catch (error) {
    els.sticker.textContent = "No data";
    els.status.textContent = `Could not load fund data: ${error.message}`;
    return;
  }

  renderRules();
  render();
  loadChanges();
}

// The summary under the table and the warning above it, for the time now:
// a stale or late update and prices behind it (see freshnessNotes). Run at
// load and on every re-check, so an open page turns late after 11:00 or stale
// once a weekday goes by. Text that hasn't changed is left alone.
function renderFreshness(now = new Date()) {
  if (!state.freshness) return;
  const { status, warning } = freshnessNotes(state.fetchedAt, state.freshness.lastPriceDate, now);
  const text = state.freshness.summary + status;
  if (els.status.textContent !== text) els.status.textContent = text;
  if (warning && els.stale.textContent !== warning) els.stale.textContent = warning;
  if (els.stale.hidden !== !warning) els.stale.hidden = !warning;
}

// Whether a re-check's request is still out, so a tab shown twice in a row
// (visibilitychange and pageshow both fire on some restores) asks only once.
let checking = false;

// When the page comes back into view: works the warnings out again for the
// time now, and at most every RECHECK_AFTER_MS fetches data/funds.json. A
// newer edition reloads the page, which keeps the view, filters, search and
// sort (they are in the URL) and loads it the usual way. The same edition, or
// a failed request, leaves the table as it is.
async function recheck() {
  renderFreshness();
  if (checking || !shouldRecheck(state.lastCheck, Date.now())) return;
  checking = true;
  state.lastCheck = Date.now();
  try {
    const response = await fetch("data/funds.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (isNewEdition(state.fetchedAt, data?.fetchedAt)) {
      location.reload();
      return;
    }
  } catch {
    // Offline or a failed request: keep what is on screen.
  } finally {
    checking = false;
  }
  renderFreshness();
}

// A link in the changes summary to the funds that entered or left. A plain
// click selects them in place, like the other controls; a click with a
// modifier key opens the link as usual.
function changeLink({ text, changed }) {
  const link = document.createElement("a");
  link.textContent = text;
  link.dataset.changed = changed;
  link.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    Object.assign(state, changeState(changed));
    els.changeFilter.value = state.changed;
    els.typeFilter.value = state.type;
    els.riskFilter.value = state.risk;
    els.search.value = state.query;
    render();
  });
  return link;
}

// Loads the previous update's data after the table is on screen, and marks
// the funds that entered or left the passing list since then. Without
// data/previous.json (before the first daily update keeps one) or with a
// broken one, the page shows nothing about changes, and a change filter from
// the URL is dropped.
async function loadChanges() {
  let changes;
  let previousFetchedAt;
  let periodChange;
  try {
    const response = await fetch("data/previous.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const previous = await response.json();
    if (!Array.isArray(previous?.funds)) throw new Error("no funds");
    changes = membershipChanges(state.funds, classifyFunds(previous.funds));
    previousFetchedAt = previous.fetchedAt;
    // Whether TEFAS's 1M period is much shorter or longer than then, which
    // moves funds across the 1M rule though their prices didn't.
    periodChange = periodChangeText(
      state.periods,
      returnPeriods(previous.funds, previous.priceDates),
      previousFetchedAt,
    );
  } catch {
    if (state.changed) {
      state.changed = DEFAULT_STATE.changed;
      updateUrl();
    }
    return;
  }
  state.entered = new Set(changes.entered);
  state.left = new Set(changes.left);
  state.changesLoaded = true;
  // Built from text nodes and links, never from HTML.
  els.changes.replaceChildren(
    ...changesSummaryParts(changes, previousFetchedAt).map((part) =>
      typeof part === "string" ? part : changeLink(part),
    ),
    ...(periodChange ? [` ${periodChange}`] : []),
  );
  els.changes.hidden = false;
  els.changeFilter.value = state.changed;
  els.changeFilter.hidden = false;
  renderCounts();
  renderBody();
  updateUrl();
}

init();
