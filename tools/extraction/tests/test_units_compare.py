"""Regression tests for `units compare` (flh_learning_units_compare_v1), R6-EXT-024.

Run by scripts/ci/python_suites.py's extraction group (unittest discovery in tools/extraction/tests).

* Every committed comparison reproduces byte for byte through the CLI from its committed inputs.
* The result does not depend on input order, including two units that share a claim key (the case that
  was order-dependent before EXTRACTION-20261121 §3 fixed it).
* Comparing an export with itself reports nothing changed; two sources are refused; inputs are not mutated.
"""

import copy
import json
import os
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from flh_extraction import units as un  # noqa: E402

E = ROOT / "fixtures" / "xsubject_v1" / "expected"
CASES = [
    ("inbox", "units-r1.json", "units-r2.json", "compare-r1-r2.json"),
    ("inbox", "units-r2.json", "units-r3-rerun.json", "compare-r2-r3-rerun.json"),
    ("revisions", "units-r1.json", "units-r2-before-decisions.json", "compare-r1-to-r2-before-decisions.json"),
    ("revisions", "units-r2.json", "units-r3.json", "compare-r2-to-r3.json"),
    ("handoff", "units-r2.json", "units-r3-followup.json", "compare-r2-r3-followup.json"),
]


def load(p):
    with open(p, encoding="utf-8") as fh:
        return json.load(fh)


def shuffled(doc, seed):
    d = copy.deepcopy(doc)
    rng = random.Random(seed)
    rng.shuffle(d["units"])
    for u in d["units"]:
        rng.shuffle(u["evidence"])
    return d


class CommittedComparisons(unittest.TestCase):
    def test_every_committed_comparison_is_listed(self):
        on_disk = sorted(str(p.relative_to(E)) for p in E.rglob("compare*.json"))
        self.assertEqual(on_disk, sorted(f"{d}/{out}" for d, _, _, out in CASES))

    def test_cli_reproduces_each_committed_comparison_byte_for_byte(self):
        # The same invocation as scripts/xsubject.py: module mode from tools/extraction, minimal env.
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin")}
        for d, old, new, out in CASES:
            with self.subTest(case=f"{d}/{out}"), tempfile.TemporaryDirectory() as tmp:
                dest = os.path.join(tmp, "c.json")
                r = subprocess.run([sys.executable, "-B", "-m", "flh_extraction.units", "compare",
                                    "--old", str(E / d / old), "--new", str(E / d / new), "--json", dest],
                                   cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual(Path(dest).read_bytes(), (E / d / out).read_bytes())

    def test_in_process_equals_committed(self):
        for d, old, new, out in CASES:
            with self.subTest(case=f"{d}/{out}"):
                self.assertEqual(un.compare(load(E / d / old), load(E / d / new)), load(E / d / out))


class Properties(unittest.TestCase):
    def setUp(self):
        self.r2 = load(E / "revisions" / "units-r2.json")
        self.r3 = load(E / "revisions" / "units-r3.json")

    def test_input_order_never_changes_the_result(self):
        first = un.compare(self.r2, self.r3)
        for seed in range(12):
            with self.subTest(seed=seed):
                got = un.compare(shuffled(self.r2, seed), shuffled(self.r3, seed + 100))
                self.assertEqual(json.dumps(got, sort_keys=True), json.dumps(first, sort_keys=True))

    def test_two_units_sharing_a_claim_key_pair_the_same_way_in_any_order(self):
        old, new = copy.deepcopy(self.r2), copy.deepcopy(self.r3)
        for doc, suffix in ((old, "a"), (new, "b")):
            twin = copy.deepcopy(doc["units"][0])
            twin["unit_id"] = "k-" + ("0" * 11) + suffix if suffix in "ab" else twin["unit_id"]
            twin["text"] = twin["text"] + " (second wording)"
            doc["units"].append(twin)
        first = un.compare(old, new)
        rows = [r for r in first["claims"] if r["claim_key"] == old["units"][0]["claim_key"]]
        self.assertEqual(len(rows), 2, rows)
        for seed in range(12):
            with self.subTest(seed=seed):
                got = un.compare(shuffled(old, seed), shuffled(new, seed + 7))
                self.assertEqual(json.dumps(got, sort_keys=True), json.dumps(first, sort_keys=True))

    def test_an_export_compared_with_itself_has_nothing_changed(self):
        c = un.compare(self.r3, copy.deepcopy(self.r3))
        self.assertTrue(c["identical_rerun"])
        self.assertTrue(c["same_text"])
        self.assertEqual(c["evidence"]["added"], [])
        self.assertEqual(c["evidence"]["removed"], [])
        self.assertEqual(c["evidence"]["moved"], [])
        self.assertEqual(c["counts"]["unchanged"], len(self.r3["units"]))
        self.assertEqual(sum(c["counts"].values()), len(self.r3["units"]))

    def test_two_sources_are_refused(self):
        other = copy.deepcopy(self.r3)
        other["source"]["source_id"] = other["source"]["source_id"] + "-other"
        with self.assertRaises(un.UnitError):
            un.compare(self.r2, other)

    def test_inputs_are_not_mutated(self):
        a, b = copy.deepcopy(self.r2), copy.deepcopy(self.r3)
        un.compare(a, b)
        self.assertEqual(a, self.r2)
        self.assertEqual(b, self.r3)


if __name__ == "__main__":
    unittest.main()
