#!/usr/bin/env python3
"""Parity cases for the Go reader of flh_learning_units_v1 (R6-EXT-022).

  python3 -I -B tools/extraction/scripts/units_go_parity.py --write   # regenerate the cases file
  python3 -I -B tools/extraction/scripts/units_go_parity.py --check   # exit 1 if the file is stale

Writes internal/learningunits/testdata/parity_cases.json: every units fixture under
tools/extraction/fixtures (path + SHA-256 + Python's verdict) and a fixed list of mutations of one
fixture, each with the exact problem list `flh_extraction.units.validate_units` returns. The Go test
(internal/learningunits) must reach the same verdicts. Values in the mutations are plain strings,
integers or null so that Python's repr is reproducible in Go.
"""
import argparse
import copy
import hashlib
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "tools" / "extraction"))
from flh_extraction import units  # noqa: E402

OUT = REPO / "internal" / "learningunits" / "testdata" / "parity_cases.json"
BASE = "tools/extraction/fixtures/xsubject_v1/expected/chemistry/units.json"


def fixtures():
    for p in sorted((REPO / "tools" / "extraction" / "fixtures").rglob("*.json")):
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            continue
        if isinstance(doc, dict) and doc.get("schema") == units.SCHEMA:
            yield p.relative_to(REPO).as_posix(), p.read_bytes(), doc


def mutations(base):
    def m(name, fn):
        d = copy.deepcopy(base)
        fn(d)
        return name, d
    u0 = lambda d: d["units"][0]
    ev0 = lambda d: d["units"][0]["evidence"][0]
    return [
        m("valid copy", lambda d: None),
        m("wrong schema", lambda d: d.__setitem__("schema", "flh_learning_units_v2")),
        m("bad fingerprint", lambda d: d["source"].__setitem__("fingerprint", "sf-XYZ")),
        m("missing run_key", lambda d: d["source"].pop("run_key")),
        m("null draft_id", lambda d: d["source"].__setitem__("draft_id", None)),
        m("numeric unit_id", lambda d: u0(d).__setitem__("unit_id", 12)),
        m("bad claim_key", lambda d: u0(d).__setitem__("claim_key", "ck-0")),
        m("bad evidence_id", lambda d: ev0(d).__setitem__("evidence_id", "ev-1")),
        m("span without evidence_key", lambda d: ev0(d).pop("evidence_key")),
        m("no span, no evidence_key needed", lambda d: [ev0(d).pop(k) for k in ("start", "end", "evidence_key")]),
        m("repeated unit id", lambda d: d["units"].append(copy.deepcopy(d["units"][0]))),
        m("bad recall id", lambda d: d["recall"][0].__setitem__("recall_id", "rx-000000000000")),
        m("recall supported_by not evidence", lambda d: d["recall"][0].__setitem__("supported_by", "k-000000000000")),
        m("recall without unit", lambda d: d["recall"][0].pop("unit_id")),
        m("not an object", lambda d: d.clear()),
    ]


def build():
    fx = [{"path": p, "sha256": hashlib.sha256(b).hexdigest(), "problems": units.validate_units(doc)} for p, b, doc in fixtures()]
    base = json.loads((REPO / BASE).read_text(encoding="utf-8"))
    cases = [{"name": n, "doc": d, "problems": units.validate_units(d)} for n, d in mutations(base)]
    return {"schema": "flh_learning_units_go_parity_v1", "generator": "tools/extraction/scripts/units_go_parity.py",
            "fixtures": fx, "mutations_of": BASE, "cases": cases}


def main(argv=None):
    ap = argparse.ArgumentParser()
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--write", action="store_true")
    g.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    text = json.dumps(build(), ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    if a.write:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT.relative_to(REPO)}")
        return 0
    if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
        print(f"stale: {OUT.relative_to(REPO)}; run --write", file=sys.stderr)
        return 1
    print("parity cases up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
