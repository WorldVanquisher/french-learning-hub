#!/usr/bin/env python3
"""One offline index over stand-in run evidence (R4-REL-056 to R4-REL-060). Standard library only.

  evidence_index.py RUN_DIR [RUN_DIR ...] --out INDEX.md [--approve RUN_ID]
  evidence_index.py [RUN_DIR ...] --checkpoints HANDOFF_ROOT [--lanes release,extraction,...] --out INDEX.md

--checkpoints (R6-REL-038) also indexes the lanes' SEALED checkpoints under HANDOFF_ROOT/<lane>/checkpoints/
cp-*/, reading only their manifests: SHA256SUMS (each listed file is re-hashed, never modified), the
"Totals:" line of CHECKPOINT.md and the number of changed-paths.txt lines. A checkpoint is SEALED when every
listed file matches, CHANGED when one differs or is missing, and INCOMPLETE without SHA256SUMS. A lane
without a handoff directory is listed as "no handoff directory" (for example a lane not opened this round).

A run directory holds results.jsonl (one row per gate: item, step, status, expected, actual, run_id,
source_commit, artifact, artifact_sha256, collected_at) and, when the run finished, summary.json
(flh-r4-rehearsal/v1: run_id, start/end, candidate, rollback, rows_sha256). The index:
- lists every gate with its item, status, source commit, artifact and collection time;
- marks a run PARTIAL when summary.json is missing, its rows_sha256 does not match results.jsonl, a
  results.jsonl line is unreadable, or results.tsv (the stand-in recorder's step log) is missing, and
  names the recovery (re-run into a NEW directory: evidence is never edited);
- redacts home paths and private endpoints (private IPv4 ranges, *.ts.net names, e-mail) in everything
  it writes;
- keeps runs apart: a row whose run_id differs from its directory's summary is refused.
--approve RUN_ID answers APPROVABLE only when exactly that run is COMPLETE with every gate PASS, and
refuses evidence that mixes runs. Exit 0 index written (and approvable when asked), 1 refused, 2 unreadable.
"""
import argparse
import hashlib
import json
import os
import re
import sys

FORMAT = "flh-r4-rehearsal/v1"
REDACT = [
    (re.compile(r"/(?:home|Users)/[^/\s\"']+"), "~"),
    (re.compile(r"\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b"), "<private-ip>"),
    (re.compile(r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b"), "<cgnat-ip>"),
    (re.compile(r"\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b"), "<tailnet-name>"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "<e-mail>"),
]


def redact(text):
    for rx, rep in REDACT:
        text = rx.sub(rep, text)
    return text


def load_run(d):
    run = {"dir": d, "rows": [], "problems": [], "summary": None}
    rp = os.path.join(d, "results.jsonl")
    if not os.path.isfile(rp):
        run["problems"].append("results.jsonl missing: no gate was recorded")
        return run
    raw = open(rp, "rb").read()
    for i, line in enumerate(raw.decode().splitlines(), 1):
        try:
            run["rows"].append(json.loads(line))
        except ValueError:
            run["problems"].append(f"results.jsonl line {i} unreadable (an interrupted write)")
    sp = os.path.join(d, "summary.json")
    if os.path.isfile(sp):
        s = json.load(open(sp))
        run["summary"] = s
        if s.get("format") != FORMAT:
            run["problems"].append(f"summary format {s.get('format')!r}")
        if s.get("rows_sha256") != hashlib.sha256(raw).hexdigest():
            run["problems"].append("results.jsonl changed after summary.json was written (rows_sha256 differs)")
    else:
        run["problems"].append("summary.json missing: the run did not finish")
    ids = {r.get("run_id") for r in run["rows"]}
    want = (run["summary"] or {}).get("run_id") or (sorted(ids)[0] if ids else None)
    run["run_id"] = want
    foreign = sorted(i for i in ids if i != want)
    if foreign:
        run["problems"].append(f"rows of other runs mixed in: {', '.join(foreign)}")
    for need in ("results.tsv",):
        if not os.path.isfile(os.path.join(d, need)):
            run["problems"].append(f"{need} missing (the stand-in recorder's log of every step)")
    run["state"] = "COMPLETE" if not run["problems"] else "PARTIAL"
    return run


def render(runs):
    out = ["# Stand-in evidence index (offline)", "",
           "Each run below is a separate body of evidence. An approval names exactly one run_id; rows of "
           "different runs never add up to one approval.", ""]
    for run in runs:
        s = run["summary"] or {}
        out.append(f"## Run `{run['run_id']}`: {run['state']}")
        out.append("")
        out.append(f"- directory: `{os.path.basename(run['dir'].rstrip('/'))}`")
        if s:
            out.append(f"- candidate: `{s.get('artifact')}` sha256 `{s.get('artifact_sha256')}` (source commit `{s.get('source_commit')}`)")
            out.append(f"- rollback: `{s.get('rollback')}`; started {s.get('started_at')}, ended {s.get('ended_at')}")
            out.append(f"- counts: {s.get('counts')}")
        for p in run["problems"]:
            out.append(f"- **PARTIAL:** {p}")
        if run["problems"]:
            out.append("- **recovery:** keep this directory as it is (evidence is never edited); re-run the rehearsal into a "
                       "NEW directory; approve only a COMPLETE run.")
        out.append("")
        out.append("| Item | Step | Status | Source commit | Artifact | Collected | Expected | Actual |")
        out.append("| --- | --- | --- | --- | --- | --- | --- | --- |")
        for r in run["rows"]:
            cells = [r.get("item"), r.get("step"), r.get("status"), (r.get("source_commit") or "")[:12],
                     (r.get("artifact_sha256") or "")[:12], r.get("collected_at"), r.get("expected"), r.get("actual")]
            out.append("| " + " | ".join(str(c).replace("|", "/").replace("\n", " ") for c in cells) + " |")
        out.append("")
    return redact("\n".join(out) + "\n")


LANES = ("release", "extraction", "workbooks", "demo-refresh")


def sha256_path(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_checkpoint(d):
    cp = {"dir": d, "name": os.path.basename(d.rstrip("/")), "state": "SEALED", "problems": [], "totals": None,
          "changed_paths": None, "sums_sha256": None, "files": 0}
    sums = os.path.join(d, "SHA256SUMS")
    if not os.path.isfile(sums):
        cp["state"] = "INCOMPLETE"
        cp["problems"].append("SHA256SUMS missing")
        return cp
    cp["sums_sha256"] = sha256_path(sums)
    with open(sums, encoding="utf-8") as fh:
        for n, line in enumerate(fh, 1):
            m = re.match(r"^([0-9a-f]{64})  ?\*?(.+)$", line.rstrip("\n"))
            if not m:
                cp["problems"].append(f"SHA256SUMS line {n} unreadable")
                continue
            cp["files"] += 1
            f = os.path.join(d, m.group(2))
            if not os.path.isfile(f):
                cp["problems"].append(f"{m.group(2)} missing")
            elif sha256_path(f) != m.group(1):
                cp["problems"].append(f"{m.group(2)} changed since the seal")
    if cp["problems"]:
        cp["state"] = "CHANGED"
    chk = os.path.join(d, "CHECKPOINT.md")
    if os.path.isfile(chk):
        with open(chk, encoding="utf-8") as fh:
            tot = [l.strip() for l in fh if l.startswith("Totals:")]
        cp["totals"] = tot[-1] if tot else None
    paths = os.path.join(d, "changed-paths.txt")
    if os.path.isfile(paths):
        with open(paths, encoding="utf-8") as fh:
            cp["changed_paths"] = sum(1 for l in fh if l.strip())
    return cp


def load_checkpoints(root, lanes):
    out = []
    for lane in lanes:
        base = os.path.join(root, lane)
        if not os.path.isdir(base):
            out.append({"lane": lane, "note": "no handoff directory (lane not opened this round?)", "checkpoints": []})
            continue
        cpd = os.path.join(base, "checkpoints")
        names = sorted(n for n in os.listdir(cpd) if n.startswith("cp-")) if os.path.isdir(cpd) else []
        out.append({"lane": lane, "note": "" if names else "no sealed checkpoint yet",
                    "checkpoints": [load_checkpoint(os.path.join(cpd, n)) for n in names]})
    return out


def render_checkpoints(lanes):
    out = ["## Sealed lane checkpoints (read-only)", "",
           "Each row re-hashes the files a checkpoint's SHA256SUMS lists; nothing is modified.", "",
           "| Lane | Checkpoint | State | SHA256SUMS sha256 | Files | Changed paths | Totals |",
           "| --- | --- | --- | --- | --- | --- | --- |"]
    for lane in lanes:
        if not lane["checkpoints"]:
            out.append(f"| {lane['lane']} | — | {lane['note']} | | | | |")
        for cp in lane["checkpoints"]:
            out.append(f"| {lane['lane']} | {cp['name']} | {cp['state']}{': ' + '; '.join(cp['problems']) if cp['problems'] else ''} "
                       f"| `{(cp['sums_sha256'] or '')[:16]}` | {cp['files']} | {cp['changed_paths'] if cp['changed_paths'] is not None else '?'} "
                       f"| {(cp['totals'] or '?').replace('Totals: ', '')} |")
    return redact("\n".join(out) + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("runs", nargs="*")
    ap.add_argument("--out", required=True)
    ap.add_argument("--approve")
    ap.add_argument("--checkpoints", help="handoff root holding <lane>/checkpoints/cp-*/ (R6-REL-038)")
    ap.add_argument("--lanes", default=",".join(LANES))
    a = ap.parse_args()
    if not a.runs and not a.checkpoints:
        ap.error("give RUN_DIR(s), --checkpoints ROOT, or both")
    try:
        runs = [load_run(d) for d in a.runs]
        lanes = load_checkpoints(a.checkpoints, [x for x in a.lanes.split(",") if x]) if a.checkpoints else []
    except (OSError, ValueError) as e:
        print(f"evidence_index: unreadable: {type(e).__name__}: {e}", file=sys.stderr)
        return 2
    with open(a.out, "w") as fh:
        fh.write(render(runs) if runs else redact("# Evidence index (offline)\n\n"))
        if lanes:
            fh.write("\n" + render_checkpoints(lanes))
    for lane in lanes:
        for cp in lane["checkpoints"]:
            print(f"{cp['state']:10} {lane['lane']}/{cp['name']}: {cp['files']} file(s)"
                  + "".join(f"\n           - {redact(p)}" for p in cp["problems"]))
        if not lane["checkpoints"]:
            print(f"{'-':10} {lane['lane']}: {lane['note']}")
    for run in runs:
        print(f"{run['state']:8} {run['run_id']}: {len(run['rows'])} row(s)"
              + "".join(f"\n         - {redact(p)}" for p in run["problems"]))
    if a.approve:
        mine = [r for r in runs if r["run_id"] == a.approve]
        others = [r for r in runs if r["run_id"] != a.approve]
        if len(mine) != 1:
            print(f"REFUSED: {len(mine)} run(s) with run_id {a.approve}; an approval names exactly one")
            return 1
        run = mine[0]
        fails = [r for r in run["rows"] if r.get("status") != "PASS"]
        if run["state"] != "COMPLETE" or fails:
            print(f"REFUSED: run {a.approve} is {run['state']} with {len(fails)} failing gate(s)")
            return 1
        if others:
            print(f"NOTE: {len(others)} other run(s) indexed alongside; they are not part of this approval")
        print(f"APPROVABLE: run {a.approve} is COMPLETE, {len(run['rows'])} gates PASS, candidate "
              f"{run['summary'].get('artifact')} sha256 {run['summary'].get('artifact_sha256')}")
    print(f"wrote {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
