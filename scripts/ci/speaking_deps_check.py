#!/usr/bin/env python3
"""Judge a Speaking test run with NumPy and PyAV installed but no torch (R6-REL-015; standard library).

  python3 -B scripts/ci/speaking_deps_check.py RESULTS.json [--min-ran N]

RESULTS.json is tools/speaking/scripts/run_tests.py --json output. PASS only when the run had no failure or
error, nothing was skipped for NumPy/PyAV, the only skips are the torch/transformers/tokenizer ones (the
training tests, which need the separate image run), and at least --min-ran tests ran. A missing or
unreadable file is a failure, never a pass. Exit 0 PASS, 1 FAIL, 2 usage.
"""
import argparse
import json
import sys

ALLOWED_SKIP_PREFIX = "needs torch"


def judge(doc, min_ran):
    problems = []
    if doc.get("failures") or doc.get("errors"):
        problems.append(f"failures {doc.get('failures')}, errors {doc.get('errors')}")
    skips = doc.get("skips_by_reason") or {}
    numpy_av = {r: n for r, n in skips.items() if "numpy" in r.lower() or " av" in r.lower()}
    if numpy_av:
        problems.append(f"tests skipped for NumPy/PyAV although they are installed: {numpy_av}")
    other = {r: n for r, n in skips.items() if r not in numpy_av and not r.startswith(ALLOWED_SKIP_PREFIX)}
    if other:
        problems.append(f"unexpected skips: {other}")
    ran = doc.get("ran", 0)
    if ran < min_ran:
        problems.append(f"only {ran} tests ran (expected at least {min_ran})")
    if not doc.get("counts_consistent", True):
        problems.append("run_tests.py reports inconsistent counts")
    return problems


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("results")
    ap.add_argument("--min-ran", type=int, default=1)
    a = ap.parse_args(argv)
    try:
        with open(a.results) as fh:
            doc = json.load(fh)
    except (OSError, ValueError) as e:
        print(f"FAIL unreadable results {a.results}: {e}")
        return 1
    problems = judge(doc, a.min_ran)
    skipped = sum((doc.get("skips_by_reason") or {}).values())
    for p in problems:
        print(f"FAIL {p}")
    print(f"{'PASS' if not problems else 'FAIL'}: ran {doc.get('ran')}, skipped {skipped} "
          f"({', '.join(f'{n} {r}' for r, n in sorted((doc.get('skips_by_reason') or {}).items())) or 'none'})")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
