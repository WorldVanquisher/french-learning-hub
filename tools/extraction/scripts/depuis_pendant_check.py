#!/usr/bin/env python3
"""depuis / pendant acceptance for knowledge_extraction_v3 (R6-EXT-058/059).

  python3 -I -B tools/extraction/scripts/depuis_pendant_check.py inputs --out INPUTS.jsonl
  python3 -I -B tools/extraction/scripts/depuis_pendant_check.py score --results RESULTS.jsonl [--json OUT.json]

The fixtures are internal/extractor/testdata/depuis_pendant_v3.json (flh_depuis_pendant_fixtures_v1),
shared with the Go tests (internal/extractor/depuis_pendant_test.go), which use the same rule:

  a unit is "about depuis/pendant" when its canonical (lowercased) contains depuis or pendant;
  exactly_one_grammar: exactly one such unit, of kind grammar, naming every word in "mentions";
  none: no such unit.

`inputs` writes extraction-render budget-run inputs (one per fixture). `score` reads budget-run
(or `run`) results and judges each fixture. It makes no network call and writes only --out/--json.
Exit: 0 every fixture passed; 1 some failed or had no valid result; 2 usage or file errors.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
FIXTURES = REPO / "internal" / "extractor" / "testdata" / "depuis_pendant_v3.json"


def load_cases(path: Path = FIXTURES) -> list[dict]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "flh_depuis_pendant_fixtures_v1":
        raise ValueError(f"{path}: not flh_depuis_pendant_fixtures_v1")
    return doc["cases"]


def judge(expect: dict, units: list[dict]) -> list[str]:
    about = [u for u in units if "depuis" in u.get("canonical", "").lower() or "pendant" in u.get("canonical", "").lower()]
    if expect["depuis_pendant_units"] == "none":
        return [f"unexpected depuis/pendant unit {u.get('canonical')!r} ({u.get('kind')})" for u in about]
    if len(about) != 1:
        return [f"want exactly one depuis/pendant unit, got {len(about)}: " + ", ".join(repr(u.get("canonical")) for u in about)]
    u, problems = about[0], []
    if u.get("kind") != "grammar":
        problems.append(f"kind {u.get('kind')}, want grammar ({u.get('canonical')!r})")
    for m in expect.get("mentions", []):
        if m not in u.get("canonical", "").lower():
            problems.append(f"canonical {u.get('canonical')!r} does not name {m}")
    return problems


def write_inputs(out: Path) -> int:
    lines = []
    for i, c in enumerate(load_cases(), start=1):
        lines.append(json.dumps({"id": c["id"], "input": {
            "entry_id": i, "original_input": c["original_input"], "original_context": c["original_context"],
            "effective_category": c["effective_category"], "effective_explanation": c["effective_explanation"],
            "resolution": "unreviewed"}}, ensure_ascii=False))
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {len(lines)} inputs to {out}")
    return 0


def score(results: Path, json_out: Path | None) -> int:
    by_id = {}
    for n, line in enumerate(results.read_text(encoding="utf-8").splitlines(), start=1):
        if line.strip():
            try:
                r = json.loads(line)
            except json.JSONDecodeError:
                print(f"{results}:{n}: not JSON", file=sys.stderr)
                return 2
            by_id[r.get("id")] = r
    report, failed = [], 0
    for c in load_cases():
        r = by_id.get(c["id"])
        if r is None:
            row = {"id": c["id"], "kind": c["kind"], "result": "MISSING", "problems": ["no result"]}
        elif not r.get("valid"):
            row = {"id": c["id"], "kind": c["kind"], "result": "INVALID",
                   "problems": [f"no valid extraction ({r.get('error_class') or r.get('reason') or 'error'})"]}
        else:
            p = judge(c["expect"], r.get("units") or [])
            row = {"id": c["id"], "kind": c["kind"], "result": "PASS" if not p else "FAIL", "problems": p,
                   "units": [{"kind": u.get("kind"), "canonical": u.get("canonical")} for u in r.get("units") or []]}
        failed += row["result"] != "PASS"
        report.append(row)
        print(f"{row['result']:7} {c['id']:30} {c['kind']:8} " + ("; ".join(row["problems"]) or
              ", ".join(f"{u['kind']}:{u['canonical']}" for u in row.get("units", [])) or "(no units)"))
    print(f"result: {len(report) - failed}/{len(report)} fixtures passed")
    if json_out:
        json_out.write_text(json.dumps({"schema": "flh_depuis_pendant_score_v1", "passed": len(report) - failed,
                                        "total": len(report), "rows": report}, ensure_ascii=False, indent=1) + "\n",
                            encoding="utf-8")
    return 0 if failed == 0 else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("inputs")
    i.add_argument("--out", type=Path, required=True)
    s = sub.add_parser("score")
    s.add_argument("--results", type=Path, required=True)
    s.add_argument("--json", type=Path)
    a = ap.parse_args(argv)
    try:
        if a.cmd == "inputs":
            return write_inputs(a.out)
        return score(a.results, a.json)
    except (OSError, ValueError) as e:
        print(f"depuis_pendant_check: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
