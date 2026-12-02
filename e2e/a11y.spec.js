// Accessibility checks: axe-core against WCAG 2.0/2.1 A and AA in each state
// the page can be in, and a keyboard walk that checks every focusable control
// gets a focus outline that stands out from what is behind it.
// Run with: npm run test:e2e (or npx playwright test e2e/a11y.spec.js)
import { test, expect } from "./fixtures.js";
import AxeBuilder from "@axe-core/playwright";
import {
  committedData,
  coverage,
  data,
  daysAfter,
  fetchedOn,
  formatCount,
  passing,
  periods,
  previousData,
  withLongPeriod,
} from "./expected.js";
import { ROW_LIMIT } from "../site/rowlimit.js";
import { withoutPassingFunds } from "../tests/fund-fixtures.mjs";

// The WCAG 2.0 and 2.1 A and AA rules, plus the best-practice rules that keep
// every piece of content inside a landmark and give the page one <main>.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const LANDMARK_RULES = [
  "landmark-one-main",
  "landmark-no-duplicate-main",
  "landmark-main-is-top-level",
  "landmark-banner-is-top-level",
  "landmark-contentinfo-is-top-level",
  "region",
];

// Each violation as its rule, impact and the elements it found, so a failure
// says what to fix.
const describe = (violations) =>
  violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => n.target.join(" ")),
  }));

async function expectNoViolations(page) {
  const wcag = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(describe(wcag.violations)).toEqual([]);
  const landmarks = await new AxeBuilder({ page }).withRules(LANDMARK_RULES).analyze();
  expect(describe(landmarks.violations)).toEqual([]);
}

const rows = (page) => page.locator("#funds tbody tr");

// Opens the page and waits until the data has been rendered.
async function open(page, search = "") {
  await page.goto(`./${search}`);
  await expect(page.locator("#pass-sticker")).toHaveText(`${formatCount(passing.length)} funds pass`);
}

// Opens the page with a previous update, so the change summary, the change
// filter and the NEW / LEFT badges show.
async function openWithChanges(page, search = "") {
  const { previous } = previousData();
  await page.route("**/data/previous.json", (route) => route.fulfill({ json: previous }));
  await open(page, search);
  await expect(page.locator("#changes")).toBeVisible();
  await expect(page.locator("#change-filter")).toBeVisible();
}

test.describe("axe finds no WCAG 2.1 A/AA violations", () => {
  // The Excluded and All views have over a thousand rows to check.
  test.slow();

  // Each view at 1280 px, with the change summary and the NEW / LEFT badges.
  // The Excluded and All views are checked first with their first ROW_LIMIT
  // rows and the Show all button, then with every row.
  for (const [view, badge, capped] of [
    ["passing", "NEW", false],
    ["excluded", "LEFT", true],
    ["all", "NEW", true],
  ]) {
    test(`in the ${view} view at 1280 px, with the change summary and badges`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openWithChanges(page);
      await page.locator(`[data-view="${view}"]`).click();
      await expect(page.locator(`[data-view="${view}"]`)).toHaveAttribute("aria-pressed", "true");
      if (capped) {
        await expect(rows(page)).toHaveCount(ROW_LIMIT);
        await expect(page.locator("#show-all")).toBeVisible();
        await expectNoViolations(page);
        await page.locator("#show-all").click();
        await expect(page.locator("#more-rows")).toBeHidden();
      }
      await expect(page.locator("#funds tbody .badge", { hasText: badge })).not.toHaveCount(0);
      await expectNoViolations(page);
    });
  }

  test("in the All view at 320 px, with the Show all button", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openWithChanges(page, "?view=all");
    await expect(page.locator("#show-all")).toBeVisible();
    await expectNoViolations(page);
  });

  test("in the Passing view at 320 px", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openWithChanges(page);
    await expectNoViolations(page);
  });

  // With the summary's sentence on a 1M period much shorter than at the
  // previous update (see withLongPeriod).
  test("in the Passing view at 320 px, with the 1M period sentence", async ({ page }) => {
    test.skip(!periods["1m"], "the served data's 1M period can't be dated");
    const { previous } = withLongPeriod(previousData().previous);
    await page.route("**/data/previous.json", (route) => route.fulfill({ json: previous }));
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page);
    await expect(page.locator("#changes")).toContainText("TEFAS's 1M returns now cover");
    await expectNoViolations(page);
  });

  // Phones lead with the code and the rule numbers (and the Reason in the
  // Excluded view), see columns.js.
  for (const view of ["passing", "excluded"]) {
    test(`in the ${view} view at 390 px, in the phone column order`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openWithChanges(page, view === "passing" ? "" : `?view=${view}`);
      await expect(page.locator("#header-row th").nth(1)).toHaveText(view === "passing" ? "1M" : "Reason");
      await expectNoViolations(page);
    });
  }

  test("when a search matches no fund", async ({ page }) => {
    await open(page);
    await page.locator("#search").fill("no fund is called this");
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator("#empty")).toBeVisible();
    await expectNoViolations(page);
  });

  test("when the filters and search leave no fund, with the button that clears them", async ({ page }) => {
    await openWithChanges(page);
    await page.locator("#risk-filter").selectOption("1");
    await page.locator("#change-filter").selectOption("entered");
    await page.locator("#search").fill("no fund is called this");
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator("#clear-filters")).toBeVisible();
    await expectNoViolations(page);
  });

  test("when the data is out of date", async ({ page }) => {
    await page.clock.setFixedTime(new Date(new Date(data.fetchedAt).getTime() + 7 * 24 * 60 * 60 * 1000));
    await open(page);
    await expect(page.locator("#stale")).toBeVisible();
    await expectNoViolations(page);
  });

  test("when the data fails to load", async ({ page }) => {
    await page.route("**/data/funds.json", (route) => route.fulfill({ status: 500, body: "" }));
    await page.goto("./");
    await expect(page.locator("#status")).toHaveText("Could not load fund data: HTTP 500");
    await expectNoViolations(page);
  });
});

// Data whose prices end a week before the update, so the page warns that
// they lag it.
test.describe("axe when the prices lag the update", () => {
  const lagging = fetchedOn(data, daysAfter(coverage.window.last, 7));
  test.use({ fundsData: lagging });

  test("finds no violations with the warning shown", async ({ page }) => {
    await page.clock.setFixedTime(new Date(new Date(lagging.fetchedAt).getTime() + 60 * 1000));
    await open(page);
    await expect(page.locator("#stale")).toContainText("TEFAS prices end on");
    await expectNoViolations(page);
  });
});

// Friday's edition seen on Monday at 11:05 Istanbul time, so the page says
// today's update hasn't arrived (see isLate in freshness.js).
test.describe("axe when today's update is late", () => {
  let time = Date.parse(`${coverage.window.last}T00:00:00Z`);
  while (new Date(time).getUTCDay() !== 5) time -= 24 * 60 * 60 * 1000;
  const friday = new Date(time).toISOString().slice(0, 10);
  const edition = fetchedOn(data, friday);
  test.use({ fundsData: edition });

  for (const width of [1280, 390, 320]) {
    test(`finds no violations with the note shown at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.clock.setFixedTime(new Date(`${daysAfter(friday, 3)}T11:05:00+03:00`));
      await open(page);
      await expect(page.locator("#stale")).toContainText("Today's update hasn't arrived yet");
      await expectNoViolations(page);
    });
  }
});

// The other checks serve data in which some funds always pass (see
// fixtures.js); this one a day when none does, with the committed previous
// update, so the Passing view is empty and the summary lists funds that left.
test.describe("axe on a day when no fund passes", () => {
  test.use({ fundsData: withoutPassingFunds(committedData) });

  test("finds no violations in the empty Passing view", async ({ page }) => {
    await page.goto("./");
    await expect(page.locator("#pass-sticker")).toHaveText("0 funds pass");
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator("#empty")).toBeVisible();
    await expect(page.locator("#clear-filters")).toBeHidden();
    await expectNoViolations(page);
  });
});

test("the page has one <main>, and the stale warning and change summary are inside it", async ({ page }) => {
  await page.clock.setFixedTime(new Date(new Date(data.fetchedAt).getTime() + 7 * 24 * 60 * 60 * 1000));
  await openWithChanges(page);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("main #stale")).toBeVisible();
  await expect(page.locator("main #changes")).toBeVisible();
  await expect(page.locator("main header, main footer")).toHaveCount(0);
});

// WCAG relative luminance and contrast ratio of two "rgb(…)" / "rgba(…)" colours.
const channels = (color) => color.match(/[\d.]+/g).map(Number);
function luminance(color) {
  const [r, g, b] = channels(color).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Tabs through the page and checks that it reaches every visible control,
// including one of each `selectors`, and that each gets a focus outline with
// 3:1 contrast against the colour behind it.
async function expectFocusOutlines(page, selectors) {
  // The controls a keyboard user should reach, in any order.
  const expected = await page.evaluate(() =>
    [...document.querySelectorAll("a[href], button, select, input")]
      .filter((el) => !el.disabled && el.checkVisibility())
      .map((el) => el.outerHTML),
  );

  // Tab from the top of the page until focus leaves the page or comes back
  // round, noting each control's outline and the colour behind it.
  const seen = [];
  for (let i = 0; i < expected.length + 5; i += 1) {
    await page.keyboard.press("Tab");
    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      // An outline drawn outside the element sits on its parent's background;
      // one drawn inside (negative offset) on its own.
      let behind = parseFloat(style.outlineOffset) < 0 ? el : el.parentElement;
      let background = "rgb(255, 255, 255)";
      for (; behind; behind = behind.parentElement) {
        const color = getComputedStyle(behind).backgroundColor;
        const alpha = color.startsWith("rgba") ? Number(color.match(/[\d.]+/g)[3]) : 1;
        if (alpha > 0) {
          background = color;
          break;
        }
      }
      const text = (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40);
      return {
        html: el.outerHTML,
        label: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${text}"`,
        focusVisible: el.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
        outlineColor: style.outlineColor,
        background,
      };
    });
    if (!focus || seen.some((s) => s.html === focus.html)) break;
    seen.push(focus);
  }

  // Tab reached every control, and those include every kind the page has.
  const reached = seen.map((s) => s.html);
  expect([...reached].sort()).toEqual([...expected].sort());
  for (const selector of selectors) {
    const html = await page.locator(selector).first().evaluate((el) => el.outerHTML);
    expect(reached, `${selector} is reached with Tab`).toContain(html);
  }

  const problems = seen
    .filter(
      (s) =>
        !s.focusVisible ||
        s.outlineStyle === "none" ||
        s.outlineWidth < 2 ||
        contrast(s.outlineColor, s.background) < 3,
    )
    .map((s) => ({
      control: s.label,
      outline: `${s.outlineStyle} ${s.outlineWidth}px ${s.outlineColor}`,
      background: s.background,
      contrast: Math.round(contrast(s.outlineColor, s.background) * 100) / 100,
    }));
  expect(problems).toEqual([]);
}

const CONTROLS = [
  "[data-view]",
  "#type-filter",
  "#risk-filter",
  "#change-filter",
  "#search",
  "#header-row button",
  "#changes a",
  ".footer-band a",
];

test("every focusable control shows a focus outline with 3:1 contrast against what is behind it", async ({
  page,
}) => {
  // A previous update adds the change filter and the summary's links.
  await openWithChanges(page);
  await expectFocusOutlines(page, [...CONTROLS, "#download-csv", "#funds tbody td.col-code a"]);
});

test("the Show all button shows a focus outline too", async ({ page }) => {
  await openWithChanges(page, "?view=excluded");
  await expect(page.locator("#show-all")).toBeVisible();
  await expectFocusOutlines(page, [...CONTROLS, "#download-csv", "#funds tbody td.col-code a", "#show-all"]);
});

test("the button that clears the filters and search shows a focus outline too", async ({ page }) => {
  // Opened with the search in the URL, so Tab starts from the top of the page.
  await openWithChanges(page, "?q=no+fund+is+called+this");
  await expect(page.locator("#clear-filters")).toBeVisible();
  await expectFocusOutlines(page, [...CONTROLS, "#clear-filters"]);
});
