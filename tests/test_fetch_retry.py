# Run with: npm test (or only these: python3 -m unittest discover -s tests -v)
"""Tests for scripts/fetch_retry.py. They make no network calls."""

import importlib.util
import io
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "fetch_retry.py"
spec = importlib.util.spec_from_file_location("fetch_retry", SCRIPT)
fetch_retry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch_retry)

DISPATCH = "workflow_dispatch"


def utc(text):
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


# Monday 2026-11-30. Istanbul is UTC+3 all year.
# The 10:15 run's first try failed at 10:17 Istanbul.
FIRST_FAILURE = utc("2026-11-30T07:17:00")


class NextTryTest(unittest.TestCase):
    def another(self, tries, now, event=DISPATCH, wait=fetch_retry.WAIT_SECONDS):
        return fetch_retry.next_try(tries, now, event, wait)[0]

    def test_first_failure_at_1015_tries_again(self):
        another, reason = fetch_retry.next_try(1, FIRST_FAILURE, DISPATCH)
        self.assertTrue(another)
        self.assertEqual(reason, "try 2 of 3 starts at 10:27 Istanbul time")

    def test_second_failure_in_time_tries_again(self):
        self.assertTrue(self.another(2, utc("2026-11-30T07:29:00")))

    def test_third_try_is_the_last(self):
        another, reason = fetch_retry.next_try(3, utc("2026-11-30T07:20:00"), DISPATCH)
        self.assertFalse(another)
        self.assertIn("last of 3 tries", reason)

    def test_no_try_starts_after_1045(self):
        # 10:36 + 10 minutes is 10:46.
        another, reason = fetch_retry.next_try(1, utc("2026-11-30T07:36:00"), DISPATCH)
        self.assertFalse(another)
        self.assertIn("10:46", reason)

    def test_a_try_may_start_at_1045(self):
        self.assertTrue(self.another(2, utc("2026-11-30T07:35:00")))

    def test_failure_at_1046_stops(self):
        self.assertFalse(self.another(1, utc("2026-11-30T07:46:00")))
        self.assertFalse(self.another(1, utc("2026-11-30T07:46:00"), wait=0))

    def test_utc_morning_is_not_istanbul_morning(self):
        # 07:40 UTC is 10:40 Istanbul: the next try would start at 10:50.
        self.assertFalse(self.another(1, utc("2026-11-30T07:40:00")))

    def test_afternoon_run_gets_no_extra_try(self):
        another, reason = fetch_retry.next_try(1, utc("2026-11-30T12:00:00"), DISPATCH)
        self.assertFalse(another)
        self.assertIn("15:10", reason)

    def test_evening_before_istanbul_midnight_stops(self):
        # 20:55 UTC Monday is 23:55 Istanbul; the next try would start at
        # 00:05 Tuesday, after Monday's 10:45.
        another, reason = fetch_retry.next_try(1, utc("2026-11-30T20:55:00"), DISPATCH)
        self.assertFalse(another)
        self.assertIn("00:05 the next day", reason)

    def test_istanbul_night_counts_as_the_new_day(self):
        # 21:50 UTC Monday is 00:50 Tuesday in Istanbul, before Tuesday's
        # 10:45, though still Monday (and past 10:45) in UTC.
        self.assertTrue(self.another(1, utc("2026-11-30T21:50:00")))

    def test_schedule_run_never_tries_again(self):
        another, reason = fetch_retry.next_try(1, FIRST_FAILURE, "schedule")
        self.assertFalse(another)
        self.assertIn("schedule run", reason)

    def test_push_run_never_tries_again(self):
        self.assertFalse(self.another(1, FIRST_FAILURE, event="push"))

    def test_max_tries(self):
        self.assertEqual(fetch_retry.max_tries(DISPATCH), 3)
        self.assertEqual(fetch_retry.max_tries("schedule"), 1)
        self.assertEqual(fetch_retry.max_tries("push"), 1)


# A stand-in for fetch_funds.py: fails while the counter file holds fewer
# than FAILURES marks, printing a traceback-style error, then succeeds.
STUB = """\
import sys
from pathlib import Path
counter = Path(sys.argv[1])
failures = int(sys.argv[2])
tries = len(counter.read_text()) if counter.exists() else 0
counter.write_text("x" * (tries + 1))
print(f"stub try {tries + 1} output")
if tries < failures:
    print("Traceback (most recent call last):", file=sys.stderr)
    print(f"ValueError: TEFAS returned 150 funds (try {tries + 1})", file=sys.stderr)
    sys.exit(1)
print("Wrote 2000 funds")
"""


class RunTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.dir))
        (self.dir / "stub.py").write_text(STUB)
        self.log = self.dir / "fetch.log"
        self.summary = self.dir / "summary.md"
        self.waits = []
        self.clock = FIRST_FAILURE

    def sleep(self, seconds):
        self.waits.append(seconds)
        self.clock += timedelta(seconds=seconds, minutes=2)

    def run_stub(self, failures, event=DISPATCH, start=FIRST_FAILURE):
        self.clock = start
        out = io.BytesIO()
        command = [
            sys.executable, "-u", str(self.dir / "stub.py"),
            str(self.dir / "count"), str(failures),
        ]
        code = fetch_retry.run(
            command, event, str(self.log), str(self.summary),
            now=lambda: self.clock, sleep=self.sleep, out=out,
        )
        return code, out.getvalue().decode()

    def summary_text(self):
        return self.summary.read_text() if self.summary.exists() else ""

    def tries(self):
        return len((self.dir / "count").read_text())

    def test_success_first_time_waits_for_nothing(self):
        code, out = self.run_stub(0)
        self.assertEqual(code, 0)
        self.assertEqual(self.waits, [])
        self.assertEqual(self.tries(), 1)
        self.assertEqual(self.log.read_text(), "stub try 1 output\nWrote 2000 funds\n")
        self.assertIn("Try 1 of 3 succeeded.", out)
        self.assertEqual(self.summary_text(), "")

    def test_success_on_try_two(self):
        code, out = self.run_stub(1)
        self.assertEqual(code, 0)
        self.assertEqual(self.waits, [600])
        self.assertEqual(self.tries(), 2)
        # The log holds only the last try's output.
        self.assertEqual(self.log.read_text(), "stub try 2 output\nWrote 2000 funds\n")
        self.assertIn(
            "Try 1 of 3 failed (exit code 1): ValueError: TEFAS returned 150 funds (try 1)",
            out,
        )
        self.assertIn("Waiting 10 minutes; try 2 of 3 starts at 10:27 Istanbul time.", out)
        self.assertIn("Try 2 of 3 succeeded.", out)
        summary = self.summary_text()
        self.assertIn("Try 2 of 3 succeeded after:", summary)
        self.assertIn("ValueError: TEFAS returned 150 funds (try 1)", summary)

    def test_every_try_fails(self):
        code, out = self.run_stub(5)
        self.assertEqual(code, 1)
        self.assertEqual(self.waits, [600, 600])
        self.assertEqual(self.tries(), 3)
        log = self.log.read_text()
        self.assertTrue(log.startswith("stub try 3 output\n"))
        self.assertIn("ValueError: TEFAS returned 150 funds (try 3)", log)
        self.assertNotIn("try 1", log)
        self.assertIn("Not trying again: that was the last of 3 tries.", out)
        summary = self.summary_text()
        self.assertIn("All 3 tries failed. The last error:", summary)
        self.assertIn("(try 3)", summary)

    def test_deadline_cuts_the_tries_short(self):
        # Try 1 fails at 10:30; try 2 starts at 10:40 and fails at 10:42;
        # try 3 would start at 10:52.
        code, out = self.run_stub(5, start=utc("2026-11-30T07:30:00"))
        self.assertEqual(code, 1)
        self.assertEqual(self.tries(), 2)
        self.assertIn("Not trying again: the next try would start at 10:52", out)
        self.assertIn("All 2 tries failed.", self.summary_text())

    def test_afternoon_dispatch_tries_once(self):
        code, out = self.run_stub(5, start=utc("2026-11-30T12:00:00"))
        self.assertEqual(code, 1)
        self.assertEqual(self.waits, [])
        self.assertEqual(self.tries(), 1)
        self.assertIn("The fetch failed and wasn't tried again", self.summary_text())

    def test_schedule_run_is_one_plain_try(self):
        code, out = self.run_stub(1, event="schedule")
        self.assertEqual(code, 1)
        self.assertEqual(self.waits, [])
        self.assertEqual(self.tries(), 1)
        # Only the fetch's own output, as before.
        self.assertEqual(out, self.log.read_text())
        self.assertNotIn("Try", out)
        self.assertEqual(self.summary_text(), "")

    def test_schedule_run_success(self):
        code, out = self.run_stub(0, event="schedule")
        self.assertEqual(code, 0)
        self.assertEqual(out, "stub try 1 output\nWrote 2000 funds\n")

    def test_main_passes_the_command(self):
        code = fetch_retry.main([
            "--event", "schedule", "--log", str(self.log), "--",
            sys.executable, "-c", "print('hi')",
        ])
        self.assertEqual(code, 0)
        self.assertEqual(self.log.read_text(), "hi\n")

    def test_signal_counts_as_failure(self):
        code = fetch_retry.run_try(
            [sys.executable, "-c", "import os, signal; os.kill(os.getpid(), signal.SIGTERM)"],
            str(self.log), io.BytesIO(),
        )
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
