"""The python-tools job fails when its run differs from the committed suite counts (standard library)."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, os.path.join(REPO, "scripts", "release"))
import suite_counts  # noqa: E402

DOC = os.path.join(REPO, "docs", "validation", "RELEASE-CHECKS-20261117.md")
RESULTS = os.path.join(REPO, "docs", "validation", "R6-PYTHON-SUITES.json")


class Wiring(unittest.TestCase):
    def test_the_python_tools_job_compares_its_own_run_after_the_suites(self):
        with open(os.path.join(REPO, ".github", "workflows", "ci.yml"), encoding="utf-8") as fh:
            job = fh.read().split("\n  python-tools:\n", 1)[1]
        run = job.index('--json "$RUNNER_TEMP/python-suites.json"')
        compare = job.index("scripts/release/suite_counts.py check")
        self.assertLess(run, compare)
        step = job[compare:].split("\n      - name:", 1)[0]
        self.assertIn("docs/validation/R6-PYTHON-SUITES.json", step)
        self.assertIn('--fresh-results "$RUNNER_TEMP/python-suites.json"', step)
        self.assertNotIn("continue-on-error", job)


class Gate(unittest.TestCase):
    def check(self, change):
        """Exit status of the CI step's command when the fresh run is the committed one, changed."""
        with open(RESULTS, encoding="utf-8") as fh:
            fresh = json.load(fh)
        change(fresh["suites"])
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "fresh.json")
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(fresh, fh)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = suite_counts.main(["check", DOC, RESULTS, "--fresh-results", path])
        return status, out.getvalue()

    def test_the_same_run_passes(self):
        self.assertEqual(self.check(lambda suites: None)[0], 0)

    def test_a_different_skip_count_is_a_note_not_a_failure(self):
        def change(suites):
            suites[0]["skipped"] += 7
        status, out = self.check(change)
        self.assertEqual(status, 0, out)
        self.assertIn("host-dependent", out)

    def test_a_new_skip_that_is_not_a_missing_dependency_fails_the_job(self):
        # Eight workbooks tests once started skipping because the tree changed; a note let it pass.
        def change(suites):
            suites[0]["skipped"] += 8
            suites[0]["skipped_other"] += 8
        status, out = self.check(change)
        self.assertEqual(status, 1, out)
        self.assertIn("skipped_other", out)

    def test_the_committed_results_classify_every_suite_that_ran(self):
        with open(RESULTS, encoding="utf-8") as fh:
            suites = json.load(fh)["suites"]
        for s in suites:
            if s["status"] != "NOT-PRESENT":
                self.assertIn("skipped_other", s, s["label"])
                self.assertEqual(sum(s["skip_reasons"].values()), s["skipped"], s["label"])

    def test_each_compared_count_fails_the_job(self):
        for key in ("ran", "expected_failures", "failures", "errors"):
            with self.subTest(key=key):
                def change(suites, key=key):
                    suites[0][key] += 1
                status, out = self.check(change)
                self.assertEqual(status, 1, out)
                self.assertIn(f"stale for {suites_label()}: {key}", out)

    def test_a_suite_that_appears_or_disappears_fails_the_job(self):
        self.assertEqual(self.check(lambda suites: suites.pop())[0], 1)
        self.assertEqual(self.check(lambda suites: suites.append(dict(suites[0], label="new-suite")))[0], 1)


def suites_label():
    with open(RESULTS, encoding="utf-8") as fh:
        return json.load(fh)["suites"][0]["label"]


if __name__ == "__main__":
    unittest.main()
