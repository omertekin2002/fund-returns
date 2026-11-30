#!/usr/bin/env python3
"""Run the TEFAS fetch, and try again when the 10:15 run's fetch fails.

The 10:15 cron-job.org run (a `workflow_dispatch` run of update.yml) is the
only data run the owner sees on a weekday morning. When its fetch fails, or
scripts/fetch_funds.py refuses the TEFAS answer, nothing else fetches until
the 12:37 fallback, which GitHub starts hours late. fetch_json already
retries each request for about a minute; this script tries the whole fetch
again about WAIT_SECONDS later, while it is still morning, so a TEFAS outage
of some minutes still gives the day its edition before the page's 11:00 late
note (LATE_AFTER in site/freshness.js).

Usage: python3 scripts/fetch_retry.py --event EVENT --log LOG
           [--summary SUMMARY] [--wait SECONDS] -- COMMAND [ARG ...]

COMMAND is the fetch (`python3 -u scripts/fetch_funds.py site/data/funds.json`).
Its output, stdout and stderr together, goes to this script's stdout and to
LOG, which holds only the last try's output, so `update_alert.py error LOG`
quotes the error that counted. The script exits with the last try's exit code.

Only `workflow_dispatch` runs (the 10:15 trigger and runs started by hand)
try again: up to MAX_TRIES tries in all, WAIT_SECONDS from the end of one
try to the start of the next, and no try starting after LAST_START Istanbul
time. Other runs (the 12:37 fallback) run COMMAND once, as before, and print
nothing of their own. For dispatch runs the script prints each try's outcome
and the wait, and adds a line to SUMMARY ($GITHUB_STEP_SUMMARY) when a later
try succeeded or when the fetch failed for good.

A repeat needs no clean-up: fetch_funds.py writes nothing until all its
checks pass, and its last steps (copying funds.json to previous.json, then
writing funds.json) leave the files as a repeat expects to find them.

Uses only the Python standard library so the workflow needs no install step.
"""

import argparse
import subprocess
import sys
import time as time_module
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

# update_alert.py sits next to this script; make it importable however this
# file is loaded (`python3 scripts/fetch_retry.py` or a test's importlib).
SCRIPTS = str(Path(__file__).resolve().parent)
if SCRIPTS not in sys.path:
    sys.path.insert(0, SCRIPTS)

from update_alert import error_text, fenced  # noqa: E402

ISTANBUL = ZoneInfo("Europe/Istanbul")

# The event of the runs that try again: the 10:15 trigger and manual runs.
RETRY_EVENT = "workflow_dispatch"
# Tries in all, the first one included.
MAX_TRIES = 3
# From the end of a failed try to the start of the next.
WAIT_SECONDS = 600
# No try starts after this Istanbul time, so that an edition a later try
# fetches is committed and deployed before the page's 11:00 late note.
LAST_START = time(10, 45)


def max_tries(event):
    """How many tries a run started by event gets at most."""
    return MAX_TRIES if event == RETRY_EVENT else 1


def next_try(tries, now, event, wait=WAIT_SECONDS):
    """Whether to start another try after `tries` failed ones: (bool, reason).

    now: the time the last try ended (timezone-aware). The next try would
    start `wait` seconds later; it is allowed only on a dispatch run, if fewer
    than MAX_TRIES tries were made, and if it would start no later than
    LAST_START on the Istanbul day of now.
    """
    if event != RETRY_EVENT:
        return False, f"only {RETRY_EVENT} runs try again, and this is a {event} run"
    if tries >= MAX_TRIES:
        return False, f"that was the last of {MAX_TRIES} tries"
    local = now.astimezone(ISTANBUL)
    start = local + timedelta(seconds=wait)
    deadline = datetime.combine(local.date(), LAST_START, tzinfo=ISTANBUL)
    if start > deadline:
        when = clock(start) if start.date() == local.date() else f"{clock(start)} the next day"
        return False, (
            f"the next try would start at {when} Istanbul time, after "
            f"{LAST_START:%H:%M}"
        )
    return True, f"try {tries + 1} of {MAX_TRIES} starts at {clock(start)} Istanbul time"


def clock(moment):
    """moment's Istanbul time as HH:MM."""
    return moment.astimezone(ISTANBUL).strftime("%H:%M")


def run_try(command, log_path, out):
    """Run command once, copying its output to out and to log_path (like tee).

    Returns its exit code; a command killed by a signal counts as 1.
    """
    with open(log_path, "wb") as log:
        with subprocess.Popen(
            command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        ) as process:
            for chunk in iter(process.stdout.readline, b""):
                out.write(chunk)
                out.flush()
                log.write(chunk)
                log.flush()
            code = process.wait()
    return code if code >= 0 else 1


def first_line(log_path):
    """The first line of the error at the end of the log at log_path."""
    try:
        with open(log_path, encoding="utf-8", errors="replace") as handle:
            text = error_text(handle.read())
    except OSError:
        text = ""
    line = text.split("\n", 1)[0].strip()
    return line or "(no error printed)"


def append_summary(summary_path, lines):
    if not summary_path:
        return
    try:
        with open(summary_path, "a", encoding="utf-8") as handle:
            handle.write("\n".join(["### Fetch tries", "", *lines]) + "\n")
    except OSError as exc:
        print(f"Couldn't write the step summary: {exc}", file=sys.stderr)


def run(command, event, log_path, summary_path=None, wait=WAIT_SECONDS,
        now=None, sleep=time_module.sleep, out=None):
    """Run the fetch with the tries event allows; return the exit code."""
    now = now or (lambda: datetime.now(timezone.utc))
    out = out or sys.stdout.buffer
    tries = max_tries(event)
    if tries == 1:
        return run_try(command, log_path, out)

    def say(text):
        out.write(f"{text}\n".encode("utf-8"))
        out.flush()

    first_error = None
    attempt = 1
    while True:
        say(f"Try {attempt} of {tries}:")
        code = run_try(command, log_path, out)
        if code == 0:
            say(f"Try {attempt} of {tries} succeeded.")
            if attempt > 1:
                append_summary(summary_path, [
                    f"Try {attempt} of {tries} succeeded after:",
                    "",
                    fenced(first_error),
                ])
            return 0

        error = first_line(log_path)
        if first_error is None:
            first_error = error
        say(f"Try {attempt} of {tries} failed (exit code {code}): {error}")
        another, reason = next_try(attempt, now(), event, wait)
        if not another:
            say(f"Not trying again: {reason}.")
            if attempt == 1:
                lines = [f"The fetch failed and wasn't tried again: {reason}. The error:"]
            else:
                lines = [f"All {attempt} tries failed. The last error:"]
            append_summary(summary_path, [*lines, "", fenced(error)])
            return code
        say(f"Waiting {format_wait(wait)}; {reason}.")
        sleep(wait)
        attempt += 1


def format_wait(seconds):
    if seconds % 60 == 0 and seconds >= 60:
        minutes = seconds // 60
        return f"{minutes} minute{'s' if minutes != 1 else ''}"
    return f"{seconds} second{'s' if seconds != 1 else ''}"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--event", required=True, help="$GITHUB_EVENT_NAME")
    parser.add_argument("--log", required=True, help="where the last try's output goes")
    parser.add_argument("--summary", help="$GITHUB_STEP_SUMMARY")
    parser.add_argument(
        "--wait", type=int, default=WAIT_SECONDS,
        help=f"seconds between tries (default {WAIT_SECONDS})",
    )
    parser.add_argument("command", nargs="+", help="the fetch command, after --")
    args = parser.parse_args(argv)
    return run(args.command, args.event, args.log, args.summary, args.wait)


if __name__ == "__main__":
    sys.exit(main())
