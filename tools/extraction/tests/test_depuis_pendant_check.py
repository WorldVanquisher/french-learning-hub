"""depuis_pendant_check.py (R6-EXT-058/059): the fixtures are well formed, `inputs` writes budget-run inputs, and
`score` passes v3-style answers and fails v2-style ones, missing and invalid results (hermetic, no network)."""

import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("depuis_pendant_check", ROOT / "scripts" / "depuis_pendant_check.py")
dp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dp)

GOOD = {
    "dp-1-contrast-present": [("grammar", "depuis vs pendant")],
    "dp-2-contrast-finished": [("grammar", "Depuis vs Pendant")],
    "dp-3-depuis-tense": [("grammar", "depuis + présent")],
    "dp-4-pendant-future": [("grammar", "pendant + futur")],
    "dp-5-incidental-vocabulary": [("vocabulary", "flaque")],
    "dp-6-incidental-conjugation": [],
}
BAD = {
    "dp-1-contrast-present": [("usage", "depuis vs pendant")],
    "dp-2-contrast-finished": [("grammar", "depuis + durée"), ("grammar", "pendant + durée")],
    "dp-3-depuis-tense": [("grammar", "il pleut — présent")],
    "dp-4-pendant-future": [("grammar", "depuis + futur")],
    "dp-5-incidental-vocabulary": [("vocabulary", "flaque"), ("grammar", "depuis + durée")],
}


def results(answers, invalid=()):
    rows = []
    for cid, units in answers.items():
        rows.append({"id": cid, "valid": cid not in invalid, "units": [{"kind": k, "canonical": c} for k, c in units],
                     "usage": {"input_tokens": 1, "output_tokens": 1}, "cost_usd": 0.0, "cost_estimated": False})
    return "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n"


class DepuisPendant(unittest.TestCase):
    def run_score(self, text):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "r.jsonl"
            p.write_text(text, encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = dp.score(p, Path(d) / "s.json")
            report = json.loads((Path(d) / "s.json").read_text(encoding="utf-8"))
        return code, out.getvalue(), report

    def test_fixtures(self):
        cases = dp.load_cases()
        self.assertEqual([c["kind"] for c in cases].count("positive"), 4)
        self.assertEqual([c["kind"] for c in cases].count("negative"), 2)
        self.assertEqual(set(GOOD), {c["id"] for c in cases})

    def test_inputs_are_budget_run_inputs(self):
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            p = Path(d) / "in.jsonl"
            self.assertEqual(dp.write_inputs(p), 0)
            rows = [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 6)
        for r in rows:
            self.assertEqual(set(r), {"id", "input"})
            self.assertEqual(set(r["input"]), {"entry_id", "original_input", "original_context", "effective_category",
                                               "effective_explanation", "resolution"})

    def test_good_answers_pass(self):
        code, out, report = self.run_score(results(GOOD))
        self.assertEqual(code, 0, out)
        self.assertEqual(report["passed"], 6)
        self.assertIn("result: 6/6 fixtures passed", out)

    def test_bad_answers_fail_each_one(self):
        answers = dict(GOOD, **BAD)
        code, out, report = self.run_score(results(answers))
        self.assertEqual(code, 1)
        failed = {r["id"] for r in report["rows"] if r["result"] == "FAIL"}
        self.assertEqual(failed, set(BAD), out)

    def test_missing_and_invalid_results_fail(self):
        answers = dict(GOOD)
        del answers["dp-6-incidental-conjugation"]
        code, out, report = self.run_score(results(answers, invalid={"dp-1-contrast-present"}))
        self.assertEqual(code, 1)
        states = {r["id"]: r["result"] for r in report["rows"]}
        self.assertEqual(states["dp-6-incidental-conjugation"], "MISSING")
        self.assertEqual(states["dp-1-contrast-present"], "INVALID")


if __name__ == "__main__":
    unittest.main()
