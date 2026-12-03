#!/usr/bin/env python3
"""Prove that splitting AGENTS.md into a constitution plus docs/contracts/ moved every rule line unchanged.

  python3 -B scripts/ci/agents_split_check.py --old OLD_AGENTS.md [--root DIR] [--allowlist FILE] [--json OUT]

OLD_AGENTS.md is the file before the split (for example `git show <base>:AGENTS.md > old.md`, run by the
owner). The new text is DIR/AGENTS.md plus every DIR/docs/contracts/*.md (DIR defaults to the repository).
Lines are compared after removing trailing whitespace; empty lines are ignored.

The check passes only when every non-empty old line occurs in the new files exactly as often as in the old
file, and no other line was added, except for the allowlist (scripts/ci/agents_split_allowlist.txt):

  old: TEXT     one occurrence of TEXT may be missing from the new files (a renamed block heading);
                TEXT must occur in the old file.
  new: TEXT     TEXT may occur in the new files any number of times (a heading, a contract header or an
                index row written by the split); TEXT must not occur in the old file, so it can never
                hide a moved rule line.
  merged: TEXT  an exact duplicate old line kept fewer times; it must still occur at least once.

Lines starting with '#' and empty lines in the allowlist are comments. Exit 0 = OK, 1 = mismatch,
2 = usage or input problem. Standard library only; reads files, writes only --json.
"""
import argparse
import collections
import glob
import json
import os
import sys

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DEFAULT_ALLOWLIST = os.path.join(REPO, "scripts", "ci", "agents_split_allowlist.txt")


def read_lines(path):
    with open(path, encoding="utf-8") as fh:
        return [ln.rstrip() for ln in fh.read().split("\n")]


def new_files(root):
    files = [os.path.join(root, "AGENTS.md")]
    files += sorted(glob.glob(os.path.join(root, "docs", "contracts", "*.md")))
    return [f for f in files if os.path.isfile(f)]


def parse_allowlist(path):
    allow = {"old": collections.Counter(), "new": set(), "merged": set()}
    for n, raw in enumerate(read_lines(path), 1):
        if not raw.strip() or raw.startswith("#"):
            continue
        kind, sep, text = raw.partition(": ")
        if not sep or kind not in allow or not text.strip():
            raise ValueError(f"{path}:{n}: expected 'old: TEXT', 'new: TEXT' or 'merged: TEXT'")
        if kind == "old":
            allow["old"][text] += 1
        else:
            allow[kind].add(text)
    return allow


def check(old_path, root, allowlist=None):
    old = [ln for ln in read_lines(old_path) if ln.strip()]
    old_count = collections.Counter(old)
    where = collections.defaultdict(list)
    new_count = collections.Counter()
    files = new_files(root)
    if not files:
        raise ValueError(f"no AGENTS.md under {root}")
    for f in files:
        rel = os.path.relpath(f, root)
        for n, ln in enumerate(read_lines(f), 1):
            if ln.strip():
                new_count[ln] += 1
                where[ln].append(f"{rel}:{n}")
    allow = parse_allowlist(allowlist) if allowlist else {"old": collections.Counter(), "new": set(), "merged": set()}
    problems = []
    for text, k in allow["old"].items():
        if old_count[text] < k:
            problems.append({"kind": "allowlist_old_absent", "text": text})
    for text in sorted(allow["new"]):
        if old_count[text]:
            problems.append({"kind": "allowlist_new_in_old", "text": text})
    for text in sorted(allow["merged"]):
        if old_count[text] < 2:
            problems.append({"kind": "allowlist_merged_not_duplicate", "text": text})
    for text in sorted(set(old_count) | set(new_count)):
        if text in allow["new"]:
            continue
        expected = old_count[text] - allow["old"][text]
        got = new_count[text]
        if text in allow["merged"]:
            ok = 1 <= got <= old_count[text]
        else:
            ok = got == max(expected, 0)
        if not ok:
            kind = "missing" if got < expected else "extra"
            problems.append({"kind": kind, "text": text, "expected": max(expected, 0), "found": got,
                             "at": where.get(text, [])})
    return {"old": os.path.abspath(old_path), "root": os.path.abspath(root),
            "files": [os.path.relpath(f, root) for f in files],
            "old_nonempty_lines": len(old), "new_nonempty_lines": sum(new_count.values()),
            "allowlist": {"old": sum(allow["old"].values()), "new": len(allow["new"]), "merged": len(allow["merged"])},
            "ok": not problems, "problems": problems}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--old", required=True, help="AGENTS.md before the split")
    ap.add_argument("--root", default=REPO, help="tree holding the new AGENTS.md and docs/contracts/")
    ap.add_argument("--allowlist", default=None, help=f"exceptions file (default: none; the split's is {DEFAULT_ALLOWLIST})")
    ap.add_argument("--json", default=None, help="also write the result as JSON")
    a = ap.parse_args(argv)
    try:
        res = check(a.old, a.root, a.allowlist)
    except (OSError, ValueError) as e:
        print(f"agents_split_check: {e}", file=sys.stderr)
        return 2
    if a.json:
        with open(a.json, "w", encoding="utf-8") as fh:
            json.dump(res, fh, indent=1, ensure_ascii=False)
            fh.write("\n")
    for p in res["problems"]:
        loc = (" at " + ", ".join(p["at"])) if p.get("at") else ""
        cnt = f" (expected {p['expected']}, found {p['found']})" if "expected" in p else ""
        print(f"{p['kind'].upper()}{cnt}{loc}: {p['text']}")
    print(f"{'OK' if res['ok'] else 'FAIL'}: {res['old_nonempty_lines']} old non-empty lines, "
          f"{res['new_nonempty_lines']} new non-empty lines in {len(res['files'])} files; allowlist old "
          f"{res['allowlist']['old']}, new {res['allowlist']['new']}, merged {res['allowlist']['merged']}; "
          f"{len(res['problems'])} problem(s)")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
