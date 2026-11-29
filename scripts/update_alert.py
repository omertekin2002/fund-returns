#!/usr/bin/env python3
"""Decide whether a data run of update.yml should report a day without data.

scripts/fetch_funds.py refuses a TEFAS response that looks wrong (too few
funds, a hole in the price window, a price day most funds are missing from,
...) before writing anything, so the site keeps serving the last good edition.
The run then fails, and the 12:37 fallback usually fails the same way. This
script tells the owner on GitHub: when the fallback's own fetch fails too, the
day ends without an edition, and it opens an issue labelled `update-failed`
that says why. The next data run that gets data in closes it.

Usage:
  python3 scripts/update_alert.py error LOG
  python3 scripts/update_alert.py decide ISSUES_JSON --event EVENT
      [--fallback-action fetch|skip|recover] [--fetch OUTCOME]
      [--commit OUTCOME] [--error TEXT] [--edition FUNDS_JSON]
      --owner LOGIN --run-url URL --readme-url URL --message-file PATH
      [--now ISO_TIME]

`error` reads the fetch step's output and prints the error as an `error`
output for $GITHUB_OUTPUT (the last `SomeError: ...` line and any lines after
it, cut short).

`decide` takes the open issues (`gh issue list --label update-failed --state
open --json number`), what the run did (the event, the fallback's action, the
outcomes of the fetch and commit steps), the error from `error` and the data
file at the tip of the branch (the edition the site serves). It prints
`action=open|comment|close|none`, `issue=<number>` and `day=<YYYY-MM-DD>` lines
for $GITHUB_OUTPUT and writes the issue body or comment to --message-file:

- open: a scheduled fallback run fetched and the fetch failed, and no issue is
  open. That was the day's second attempt, so the day has no edition.
- comment: the same while an issue is already open (one comment per day).
- close: a data run fetched and committed, or the fallback found the day's
  edition committed (`skip` or `recover`), while an issue is open.
- none: anything else. A failed 10:15 or manual run alone opens nothing, so a
  short TEFAS outage that the fallback gets past makes no noise.

The day of a fallback run is the day of its schedule (check_trigger.py's
`trigger_day`), so a fallback that starts after midnight names the day before.
It only decides; the workflow makes the API calls.

Uses only the Python standard library so the workflow needs no install step.
"""

import argparse
import json
import re
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

# check_trigger.py sits next to this script; make it importable however this
# file is loaded (`python3 scripts/update_alert.py` or a test's importlib).
SCRIPTS = str(Path(__file__).resolve().parent)
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

from check_trigger import parse_time, trigger_day  # noqa: E402

ISTANBUL = ZoneInfo("Europe/Istanbul")

# The error quoted in the issue is cut to this many lines and characters.
MAX_ERROR_LINES = 8
MAX_ERROR_CHARS = 500

# The last line of a Python traceback: `ValueError: ...`, `urllib.error.
# HTTPError: ...`, or a bare `KeyboardInterrupt`.
ERROR_LINE = re.compile(r"^[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt)\b(?::|$)")
# Control characters other than tab and newline (for example ANSI colours).
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")

NO_ERROR = "(The fetch step printed no error; see the run log.)"


def cut(text):
    """text without control characters, cut to MAX_ERROR_LINES/CHARS."""
    text = CONTROL.sub("", text.replace("\r\n", "\n").replace("\r", "\n")).strip()
    lines = text.split("\n")
    cut_short = len(lines) > MAX_ERROR_LINES
    text = "\n".join(lines[:MAX_ERROR_LINES])
    if len(text) > MAX_ERROR_CHARS:
        text = text[:MAX_ERROR_CHARS].rstrip()
        cut_short = True
    return text + (" …" if cut_short else "")


def error_text(log):
    """The error at the end of a fetch log: the last traceback line onwards.

    Falls back to the last non-empty line when there is no traceback (for
    example when the step timed out), and to "" for an empty log.
    """
    lines = log.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    for index in range(len(lines) - 1, -1, -1):
        if ERROR_LINE.match(lines[index]):
            return cut("\n".join(lines[index:]))
    for line in reversed(lines):
        if line.strip():
            return cut(line)
    return ""


def output_line(name, value):
    """A $GITHUB_OUTPUT entry, using a delimiter when value spans lines."""
    if "\n" not in value:
        return f"{name}={value}\n"
    while True:
        delimiter = f"EOF_{secrets.token_hex(8)}"
        if delimiter not in value:
            return f"{name}<<{delimiter}\n{value}\n{delimiter}\n"


def fenced(text):
    """text as a Markdown code block that nothing in it can close early.

    Inside a code block GitHub renders no Markdown, links no `@mentions` or
    `#references` and pings nobody. The fence is longer than any run of
    backticks in the text, so a backtick in the error can't end the block.
    """
    text = cut(text) if text.strip() else NO_ERROR
    longest = max((len(run) for run in re.findall(r"`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}text\n{text}\n{fence}"


def edition(data):
    """A one-line description of a funds.json edition, or None if unreadable."""
    if not isinstance(data, dict):
        return None
    try:
        fetched = parse_time(data["fetchedAt"]).astimezone(ISTANBUL)
    except (KeyError, TypeError, AttributeError, ValueError):
        return None
    text = f"the data fetched at {fetched:%Y-%m-%d %H:%M} Istanbul time"
    dates = data.get("priceDates")
    if isinstance(dates, list) and dates and isinstance(dates[-1], str):
        text += f" (prices up to {dates[-1]})"
    return text


def read_edition(path):
    """The edition in the data file at path, or None if it can't be read."""
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            return edition(json.load(handle))
    except (OSError, ValueError):
        return None


def run_day(event, now):
    """The Istanbul day a run belongs to: the scheduled day for the fallback."""
    if event == "schedule":
        return trigger_day(now)
    return now.astimezone(ISTANBUL).date()


def decide(event, fallback_action, fetch, commit, open_issues, now):
    """Return (action, issue number or None, day).

    fetch and commit are the steps' outcomes (`success`, `failure`, `skipped`
    or "" when the step didn't run).
    """
    day = run_day(event, now)
    issue = min((item["number"] for item in open_issues), default=None)
    data_run = event == "workflow_dispatch" or (
        event == "schedule" and fallback_action == "fetch"
    )
    if (
        event == "schedule"
        and fallback_action == "fetch"
        and fetch == "failure"
    ):
        return ("comment" if issue else "open"), issue, day
    got_data = (data_run and fetch == "success" and commit == "success") or (
        event == "schedule" and fallback_action in ("skip", "recover")
    )
    if got_data and issue:
        return "close", issue, day
    return "none", issue, day


def message(action, day, error, served, owner, run_url, readme_url, fallback_action=""):
    """The issue body (open) or comment (comment, close) for an action."""
    served = served or "the last edition (its data file couldn't be read)"
    if action == "open":
        return (
            f"@{owner} No new fund data was published on {day}.\n"
            "\n"
            "The 12:37 fallback run fetched the day's data from TEFAS and "
            "`scripts/fetch_funds.py` failed or refused it, so nothing was "
            "written, and the 10:15 run didn't publish the day's data either. "
            f"The site still serves {served}.\n"
            "\n"
            "The error:\n"
            "\n"
            f"{fenced(error)}\n"
            "\n"
            f"What it means and where the limits live: [When an update is "
            f"refused]({readme_url}). This issue closes itself after the next "
            "run that gets data in.\n"
            "\n"
            f"Fallback run: {run_url}\n"
        )
    if action == "comment":
        return (
            f"No new fund data was published on {day} either. The site still "
            f"serves {served}.\n"
            "\n"
            f"{fenced(error)}\n"
            "\n"
            f"Fallback run: {run_url}\n"
        )
    if action == "close":
        if fallback_action in ("skip", "recover"):
            how = f"The fallback run found the data for {day} committed"
        else:
            how = f"The update on {day} fetched and committed new data"
        return (
            f"{how}, so data flows again: the site now has {served}. Closing.\n"
            "\n"
            f"Run: {run_url}\n"
        )
    return ""


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)

    error_parser = commands.add_parser("error", help="print the fetch log's error")
    error_parser.add_argument("log", help="the fetch step's output")

    decide_parser = commands.add_parser("decide", help="decide what to report")
    decide_parser.add_argument("issues", help="gh issue list JSON")
    decide_parser.add_argument("--event", required=True)
    decide_parser.add_argument("--fallback-action", default="")
    decide_parser.add_argument("--fetch", default="")
    decide_parser.add_argument("--commit", default="")
    decide_parser.add_argument("--error", default="")
    decide_parser.add_argument("--edition", help="site/data/funds.json at the tip")
    decide_parser.add_argument("--owner", required=True)
    decide_parser.add_argument("--run-url", required=True)
    decide_parser.add_argument("--readme-url", required=True)
    decide_parser.add_argument("--message-file", required=True)
    decide_parser.add_argument("--now", type=parse_time, help="default: the current time")
    args = parser.parse_args(argv)

    if args.command == "error":
        try:
            with open(args.log, encoding="utf-8", errors="replace") as handle:
                log = handle.read()
        except FileNotFoundError:
            log = ""
        sys.stdout.write(output_line("error", error_text(log)))
        return

    with open(args.issues, encoding="utf-8") as handle:
        open_issues = json.load(handle)
    now = args.now or datetime.now(timezone.utc)
    action, issue, day = decide(
        args.event, args.fallback_action, args.fetch, args.commit, open_issues, now
    )
    with open(args.message_file, "w", encoding="utf-8") as handle:
        handle.write(
            message(
                action,
                day,
                args.error,
                read_edition(args.edition),
                args.owner,
                args.run_url,
                args.readme_url,
                args.fallback_action,
            )
        )
    print(f"action={action}")
    print(f"issue={issue or ''}")
    print(f"day={day.isoformat()}")
    print(f"Update day {day}: {action}", file=sys.stderr)


if __name__ == "__main__":
    main()
