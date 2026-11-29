# Run with: npm test (or only these: python3 -m unittest discover -s tests -v)
"""Tests for scripts/update_alert.py. They make no network calls."""

import contextlib
import importlib.util
import io
import json
import re
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "update_alert.py"
spec = importlib.util.spec_from_file_location("update_alert", SCRIPT)
update_alert = importlib.util.module_from_spec(spec)
spec.loader.exec_module(update_alert)

OWNER = "owner-login"
RUN_URL = "https://github.com/o/r/actions/runs/1"
README_URL = "https://github.com/o/r#when-an-update-is-refused"


def utc(text):
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


# Monday 2026-11-30: the 10:15 dispatch run, and the fallback at 12:37.
DISPATCH_NOW = utc("2026-11-30T07:15:30")
FALLBACK_NOW = utc("2026-11-30T09:37:00")
# The same fallback started late, at 00:40 Tuesday Istanbul time.
LATE_FALLBACK_NOW = utc("2026-11-30T21:40:00")

# The end of a real fetch_funds.py run refused by check_fund_count.
TRACEBACK = """\
Attempt 1/4 failed: HTTP Error 503: Service Unavailable
Traceback (most recent call last):
  File "/home/runner/work/fund-returns/scripts/fetch_funds.py", line 645, in <module>
    main()
  File "/home/runner/work/fund-returns/scripts/fetch_funds.py", line 616, in main
    check_fund_count(funds, existing)
  File "/home/runner/work/fund-returns/scripts/fetch_funds.py", line 266, in check_fund_count
    raise ValueError(
ValueError: TEFAS returned 150 funds, fewer than the 200 expected; the list may be cut off
"""
ERROR_LINE = (
    "ValueError: TEFAS returned 150 funds, fewer than the 200 expected; "
    "the list may be cut off"
)

EDITION = {
    "fetchedAt": "2026-11-27T07:15:34Z",
    "funds": [],
    "priceDates": ["2026-11-25", "2026-11-26"],
}


class DecideTest(unittest.TestCase):
    def decide(self, event, fallback="", fetch="", commit="", issues=(), now=FALLBACK_NOW):
        action, issue, _day = update_alert.decide(
            event, fallback, fetch, commit, list(issues), now
        )
        return action, issue

    def test_failed_fallback_fetch_opens_an_issue(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "failure", "skipped"), ("open", None)
        )

    def test_failed_fallback_fetch_with_an_open_issue_comments(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "failure", "skipped", [{"number": 95}]),
            ("comment", 95),
        )

    def test_comments_on_the_oldest_open_issue(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "failure", "", [{"number": 99}, {"number": 95}]),
            ("comment", 95),
        )

    def test_failed_dispatch_run_alone_opens_nothing(self):
        self.assertEqual(
            self.decide("workflow_dispatch", "", "failure", "skipped", now=DISPATCH_NOW),
            ("none", None),
        )

    def test_failed_dispatch_run_with_an_open_issue_leaves_it(self):
        self.assertEqual(
            self.decide(
                "workflow_dispatch", "", "failure", "skipped", [{"number": 95}],
                now=DISPATCH_NOW,
            ),
            ("none", 95),
        )

    def test_successful_fallback_after_a_failed_dispatch_opens_nothing(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "success", "success"), ("none", None)
        )

    def test_successful_dispatch_closes_the_open_issue(self):
        self.assertEqual(
            self.decide(
                "workflow_dispatch", "", "success", "success", [{"number": 95}],
                now=DISPATCH_NOW,
            ),
            ("close", 95),
        )

    def test_successful_fallback_fetch_closes_the_open_issue(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "success", "success", [{"number": 95}]),
            ("close", 95),
        )

    def test_fallback_that_finds_the_edition_committed_closes_the_issue(self):
        for fallback in ("skip", "recover"):
            with self.subTest(fallback=fallback):
                self.assertEqual(
                    self.decide("schedule", fallback, "skipped", "skipped", [{"number": 95}]),
                    ("close", 95),
                )

    def test_skip_without_an_open_issue_does_nothing(self):
        self.assertEqual(self.decide("schedule", "skip", "skipped", "skipped"), ("none", None))

    def test_fetch_that_wasnt_committed_doesnt_close(self):
        self.assertEqual(
            self.decide("schedule", "fetch", "success", "failure", [{"number": 95}]),
            ("none", 95),
        )

    def test_fallback_whose_decision_failed_does_nothing(self):
        # "Decide what the fallback does" failed: no action, no fetch.
        self.assertEqual(self.decide("schedule", "", "", "", [{"number": 95}]), ("none", 95))

    def test_push_runs_do_nothing(self):
        self.assertEqual(
            self.decide("push", "", "", "", [{"number": 95}]), ("none", 95)
        )

    def test_fallback_after_midnight_names_the_scheduled_day(self):
        _action, _issue, day = update_alert.decide(
            "schedule", "fetch", "failure", "", [], LATE_FALLBACK_NOW
        )
        self.assertEqual(day, date(2026, 11, 30))

    def test_dispatch_run_names_its_own_day(self):
        _action, _issue, day = update_alert.decide(
            "workflow_dispatch", "", "success", "success", [], DISPATCH_NOW
        )
        self.assertEqual(day, date(2026, 11, 30))


class ErrorTextTest(unittest.TestCase):
    def test_takes_the_last_traceback_line(self):
        self.assertEqual(update_alert.error_text(TRACEBACK), ERROR_LINE)

    def test_keeps_the_lines_of_a_multi_line_message(self):
        log = TRACEBACK.replace(ERROR_LINE, "ValueError: first line\nsecond line")
        self.assertEqual(update_alert.error_text(log), "ValueError: first line\nsecond line")

    def test_takes_the_last_of_several_errors(self):
        log = "OSError: earlier\nsomething\nRuntimeError: Could not fetch data from TEFAS\n"
        self.assertEqual(
            update_alert.error_text(log), "RuntimeError: Could not fetch data from TEFAS"
        )

    def test_dotted_exception_names_count(self):
        log = "Traceback ...\nurllib.error.HTTPError: HTTP Error 500: Internal Server Error\n"
        self.assertEqual(
            update_alert.error_text(log),
            "urllib.error.HTTPError: HTTP Error 500: Internal Server Error",
        )

    def test_indented_lines_are_not_errors(self):
        log = "    raise ValueError(\nfinal words\n"
        self.assertEqual(update_alert.error_text(log), "final words")

    def test_without_a_traceback_takes_the_last_line(self):
        self.assertEqual(
            update_alert.error_text("Attempt 4/4 failed: timed out\n\n"),
            "Attempt 4/4 failed: timed out",
        )

    def test_empty_log(self):
        self.assertEqual(update_alert.error_text(""), "")

    def test_long_error_is_cut(self):
        text = update_alert.error_text("ValueError: " + "x" * 5000)
        self.assertLessEqual(len(text), update_alert.MAX_ERROR_CHARS + 2)
        self.assertTrue(text.endswith(" …"))

    def test_many_lines_are_cut(self):
        text = update_alert.error_text("ValueError: start\n" + "row\n" * 100)
        self.assertEqual(len(text.split("\n")), update_alert.MAX_ERROR_LINES)
        self.assertTrue(text.endswith(" …"))

    def test_control_characters_are_removed(self):
        self.assertEqual(
            update_alert.error_text("ValueError: \x1b[31mred\x1b[0m\r\n"),
            "ValueError: [31mred[0m",
        )


class OutputLineTest(unittest.TestCase):
    def test_single_line(self):
        self.assertEqual(update_alert.output_line("error", "ValueError: x"), "error=ValueError: x\n")

    def test_multi_line_uses_a_delimiter_not_in_the_value(self):
        value = "ValueError: a\nEOF\nb"
        line = update_alert.output_line("error", value)
        match = re.fullmatch(r"error<<(EOF_[0-9a-f]{16})\n(.*)\n\1\n", line, re.S)
        self.assertIsNotNone(match)
        self.assertEqual(match.group(2), value)


class FencedTest(unittest.TestCase):
    def test_backticks_cant_close_the_block(self):
        block = update_alert.fenced("ValueError: ```\n```` @someone")
        fence = block.split("\n")[0].removesuffix("text")
        self.assertEqual(fence, "`" * 5)
        self.assertTrue(block.endswith("\n" + fence))
        # No line inside the block is a fence of that length or longer.
        for line in block.split("\n")[1:-1]:
            self.assertFalse(line.startswith(fence))

    def test_mentions_stay_inside_the_code_block(self):
        block = update_alert.fenced("ValueError: ask @someone about #12")
        self.assertEqual(block, "```text\nValueError: ask @someone about #12\n```")

    def test_empty_error_says_so(self):
        self.assertIn("printed no error", update_alert.fenced("  "))

    def test_long_error_given_directly_is_cut(self):
        block = update_alert.fenced("x" * 5000)
        self.assertLess(len(block), update_alert.MAX_ERROR_CHARS + 20)


class EditionTest(unittest.TestCase):
    def test_describes_the_fetch_time_and_last_price_date(self):
        self.assertEqual(
            update_alert.edition(EDITION),
            "the data fetched at 2026-11-27 10:15 Istanbul time (prices up to 2026-11-26)",
        )

    def test_without_price_dates(self):
        self.assertEqual(
            update_alert.edition({"fetchedAt": "2026-11-27T07:15:34Z"}),
            "the data fetched at 2026-11-27 10:15 Istanbul time",
        )

    def test_unreadable_editions(self):
        for data in (None, [], {}, {"fetchedAt": 5}, {"fetchedAt": "yesterday"}):
            with self.subTest(data=data):
                self.assertIsNone(update_alert.edition(data))

    def test_missing_file(self):
        self.assertIsNone(update_alert.read_edition("/nonexistent/funds.json"))
        self.assertIsNone(update_alert.read_edition(None))


class MessageTest(unittest.TestCase):
    def message(self, action, error=ERROR_LINE, served="the data fetched at X", fallback="fetch"):
        return update_alert.message(
            action, date(2026, 11, 30), error, served, OWNER, RUN_URL, README_URL, fallback
        )

    def test_new_issue_mentions_the_owner_and_quotes_the_error(self):
        body = self.message("open")
        self.assertTrue(body.startswith(f"@{OWNER} "))
        self.assertIn("2026-11-30", body)
        self.assertIn(f"```text\n{ERROR_LINE}\n```", body)
        self.assertIn("still serves the data fetched at X", body)
        self.assertIn(README_URL, body)
        self.assertIn(RUN_URL, body)

    def test_owner_is_the_only_mention_outside_code(self):
        body = self.message("open", error="ValueError: @attacker ``` @other")
        outside = re.sub(r"(`{3,}).*?\1", "", body, flags=re.S)
        self.assertEqual(re.findall(r"@\w[\w-]*", outside), [f"@{OWNER}"])

    def test_comment_has_the_day_the_error_and_the_run(self):
        body = self.message("comment")
        self.assertIn("2026-11-30 either", body)
        self.assertIn(ERROR_LINE, body)
        self.assertIn(RUN_URL, body)
        self.assertNotIn(f"@{OWNER}", body)

    def test_closing_comment_names_the_edition_now_in(self):
        body = self.message("close", served="the data fetched at Y")
        self.assertIn("fetched and committed new data", body)
        self.assertIn("now has the data fetched at Y", body)
        self.assertIn(RUN_URL, body)

    def test_closing_comment_for_a_committed_edition(self):
        body = self.message("close", fallback="skip")
        self.assertIn("found the data for 2026-11-30 committed", body)

    def test_unreadable_edition(self):
        self.assertIn("couldn't be read", self.message("open", served=None))

    def test_no_action_has_no_message(self):
        self.assertEqual(self.message("none"), "")


class MainTest(unittest.TestCase):
    def run_main(self, argv):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            update_alert.main(argv)
        return stdout.getvalue()

    def decide(self, issues, *args):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / "issues.json").write_text(json.dumps(issues), encoding="utf-8")
            (tmp / "funds.json").write_text(json.dumps(EDITION), encoding="utf-8")
            output = self.run_main(
                [
                    "decide",
                    str(tmp / "issues.json"),
                    *args,
                    "--edition", str(tmp / "funds.json"),
                    "--owner", OWNER,
                    "--run-url", RUN_URL,
                    "--readme-url", README_URL,
                    "--message-file", str(tmp / "message.md"),
                ]
            )
            return output, (tmp / "message.md").read_text(encoding="utf-8")

    def test_failed_fallback_prints_outputs_and_writes_the_issue_body(self):
        output, body = self.decide(
            [],
            "--event", "schedule", "--fallback-action", "fetch",
            "--fetch", "failure", "--commit", "skipped",
            "--error", ERROR_LINE, "--now", "2026-11-30T21:40:00Z",
        )
        self.assertEqual(output, "action=open\nissue=\nday=2026-11-30\n")
        self.assertIn(f"@{OWNER}", body)
        self.assertIn(ERROR_LINE, body)
        self.assertIn("prices up to 2026-11-26", body)

    def test_error_that_looks_like_an_option(self):
        # update.yml passes --error=TEXT, so an error starting with "-" is
        # still the error, not another option.
        _output, body = self.decide(
            [],
            "--event", "schedule", "--fallback-action", "fetch", "--fetch", "failure",
            "--error=--owner attacker", "--now", "2026-11-30T10:00:00Z",
        )
        self.assertIn("```text\n--owner attacker\n```", body)
        self.assertTrue(body.startswith(f"@{OWNER} "))

    def test_close_names_the_issue(self):
        output, body = self.decide(
            [{"number": 95}],
            "--event", "workflow_dispatch", "--fetch", "success", "--commit", "success",
            "--now", "2026-12-01T07:15:30Z",
        )
        self.assertEqual(output, "action=close\nissue=95\nday=2026-12-01\n")
        self.assertIn("Closing", body)

    def test_nothing_to_do_writes_an_empty_message(self):
        output, body = self.decide(
            [], "--event", "workflow_dispatch", "--fetch", "failure",
            "--now", "2026-11-30T07:15:30Z",
        )
        self.assertEqual(output, "action=none\nissue=\nday=2026-11-30\n")
        self.assertEqual(body, "")

    def test_error_command_prints_the_github_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "fetch.log"
            log.write_text(TRACEBACK, encoding="utf-8")
            self.assertEqual(self.run_main(["error", str(log)]), f"error={ERROR_LINE}\n")

    def test_error_command_with_a_missing_log(self):
        self.assertEqual(self.run_main(["error", "/nonexistent/fetch.log"]), "error=\n")


if __name__ == "__main__":
    unittest.main()
