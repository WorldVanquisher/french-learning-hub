#!/usr/bin/env python3
"""suite_counts.py and the generated counts in RELEASE-CHECKS (R6-REL-016; standard library)."""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
spec = importlib.util.spec_from_file_location("suite_counts", os.path.join(HERE, "suite_counts.py"))
SC = importlib.util.module_from_spec(spec)
spec.loader.exec_module(SC)
COMMITTED = os.path.join(REPO, "docs", "validation", "R6-PYTHON-SUITES.json")
CHECKS_DOC = os.path.join(REPO, "docs", "validation", "RELEASE-CHECKS-20261117.md")


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = SC.main(argv)
    return code, out.getvalue()


def results(**over):
    s = {"label": "release", "status": "PASS", "ran": 20, "skipped": 0, "expected_failures": 0, "failures": 0, "errors": 0}
    s.update(over)
    return {"format": "flh-python-suites/v1", "hermetic": True, "trapped_calls": [], "suites": [s]}


class SuiteCounts(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.json = os.path.join(self.d, "r.json")
        self.doc = os.path.join(self.d, "doc.md")
        self.write_json(results())
        with open(self.doc, "w") as fh:
            fh.write(f"Intro.\n\n{SC.BEGIN}\nstale\n{SC.END}\n\nOutro.\n")

    def write_json(self, doc):
        with open(self.json, "w") as fh:
            json.dump(doc, fh)

    def test_update_then_check_passes_and_keeps_the_prose(self):
        self.assertEqual(run(["update", self.doc, self.json])[0], 0)
        self.assertEqual(run(["check", self.doc, self.json, "--no-handwritten"])[0], 0)
        text = open(self.doc).read()
        self.assertTrue(text.startswith("Intro.\n\n") and text.endswith("\n\nOutro.\n"))
        self.assertIn("| release | PASS | 20 | 0 | 0 | 0 | 0 |", text)

    def test_new_results_make_the_document_stale(self):
        run(["update", self.doc, self.json])
        self.write_json(results(ran=21))
        code, out = run(["check", self.doc, self.json])
        self.assertEqual(code, 1)
        self.assertIn("differs from the results file", out)

    def test_handwritten_counts_outside_the_block_are_findings(self):
        run(["update", self.doc, self.json])
        with open(self.doc, "a") as fh:
            fh.write("The suite (13 tests) passed; it printed Ran 20 tests.\n")
        code, out = run(["check", self.doc, self.json, "--no-handwritten"])
        self.assertEqual(code, 1)
        self.assertIn("'(13 tests'", out)
        self.assertIn("'Ran 20 tests'", out)

    def test_a_document_without_its_block_fails(self):
        with open(self.doc, "w") as fh:
            fh.write("no block\n")
        self.assertEqual(run(["check", self.doc, self.json])[0], 1)
        self.assertEqual(run(["update", self.doc, self.json])[0], 2)

    def fresh(self, **over):
        p = os.path.join(self.d, "fresh.json")
        with open(p, "w") as fh:
            json.dump(results(**over), fh)
        return p

    def test_fresh_results_that_match_are_ok_and_skips_are_only_a_note(self):
        run(["update", self.doc, self.json])
        code, out = run(["check", self.doc, self.json, "--fresh-results", self.fresh(skipped=3)])
        self.assertEqual(code, 0, out)
        self.assertIn("skipped 0 → 3 (host-dependent; not a finding)", out)

    def test_a_stale_results_file_is_a_finding_even_when_the_document_matches_it(self):
        # R6-REL-056: the document and the committed JSON agree, but the suites have grown since.
        run(["update", self.doc, self.json])
        self.assertEqual(run(["check", self.doc, self.json])[0], 0)
        code, out = run(["check", self.doc, self.json, "--fresh-results", self.fresh(ran=23)])
        self.assertEqual(code, 1)
        self.assertIn("the results file is stale for release: ran 20 → 23", out)
        code, out = run(["check", self.doc, self.json, "--fresh-results", self.fresh(status="FAIL", failures=1)])
        self.assertIn("status PASS → FAIL, failures 0 → 1", out)

    def test_a_suite_added_or_removed_is_a_finding(self):
        run(["update", self.doc, self.json])
        other = results(); other["suites"][0]["label"] = "speaking"
        p = os.path.join(self.d, "other.json")
        with open(p, "w") as fh:
            json.dump(other, fh)
        code, out = run(["check", self.doc, self.json, "--fresh-results", p])
        self.assertEqual(code, 1)
        self.assertIn("suite release is in the results file but not in a fresh run", out)
        self.assertIn("suite speaking ran now but is missing from the results file", out)

    def test_fresh_runs_the_suites(self):
        run(["update", self.doc, self.json])
        calls = []
        real = SC.run_suites
        SC.run_suites = lambda: calls.append(1) or results(ran=21)
        try:
            code, out = run(["check", self.doc, self.json, "--fresh"])
        finally:
            SC.run_suites = real
        self.assertEqual((code, calls), (1, [1]))
        self.assertIn("ran 20 → 21", out)

    def test_a_failing_suite_shows_in_the_total(self):
        self.write_json(results(status="FAIL", failures=1))
        self.assertIn("| **total** | FAIL |", SC.render(json.load(open(self.json)), "0" * 64, "r.json"))


class Committed(unittest.TestCase):
    def test_release_checks_doc_matches_the_committed_results(self):
        code, out = run(["check", CHECKS_DOC, COMMITTED, "--no-handwritten"])
        self.assertEqual(code, 0, out)

    def test_committed_results_come_from_a_hermetic_run(self):
        # Not "all PASS": the committed file records whatever the run printed, and the table shows it.
        doc = json.load(open(COMMITTED))
        self.assertTrue(doc["hermetic"])
        self.assertEqual(doc["trapped_calls"], [])
        self.assertEqual(sorted(s["label"] for s in doc["suites"]),
                         ["ci-runner", "extraction", "invite", "private-staging", "release", "speaking",
                          "upgrade-nodocker", "workbooks"])

    def test_committed_results_list_exactly_the_registered_suites(self):
        # A suite added to python_suites.SUITES (or dropped) without refreshing the committed counts.
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "ci"))
        import python_suites
        doc = json.load(open(COMMITTED))
        self.assertEqual(sorted(s["label"] for s in doc["suites"]), sorted(python_suites.SUITES))


if __name__ == "__main__":
    unittest.main()
