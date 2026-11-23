#!/usr/bin/env python3
"""Paths that differ only by letter case once the extension is removed (standard library only).

  python3 -B scripts/ci/case_collisions.py                      # walk the working tree (no Git)
  python3 -B scripts/ci/case_collisions.py --git                # tracked paths only (git ls-files; CI)
  python3 -B scripts/ci/case_collisions.py --root web/src       # only paths under these prefixes (repeatable)
  python3 -B scripts/ci/case_collisions.py --paths FILE         # read paths (one per line) instead of Git
  python3 -B scripts/ci/case_collisions.py --allow web/src/components/recordstage ...

On a case-insensitive file system (Windows, default macOS) `import "./RecordStage"`
can resolve to `recordStage.ts`, so two files whose extension-less paths differ
only by case break typecheck, build and tests there while Linux CI stays green.
Two kinds of group are reported:

- module collisions: JavaScript/TypeScript modules (.ts .tsx .js .jsx .mjs .cjs
  .mts .cts) whose lowercased paths without the extension are equal but whose
  spellings differ (`web/src/components/RecordStage.tsx` and
  `web/src/components/recordStage.ts`): an extension-less import can resolve to
  the wrong one. The same spelling with two extensions (`workspace.css`,
  `workspace.tsx`) is not a collision;
- path collisions: any two files whose full paths differ only by case
  (`a/README.md`, `a/readme.md`): they cannot coexist on those file systems.

`REPORT.md` beside `report.json` is neither: different names, and no import
resolves between them.

`--allow KEY` (repeatable) accepts one known group by its lowercased,
extension-less key, and an allowlist entry that no longer matches any group
fails the run, so a fixed collision forces the allowlist to be removed.
Exit 0 when every group is allowed, 1 otherwise, 2 on a usage problem.
"""
import argparse
import os
import subprocess
import sys

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SKIP_DIRS = {".git", "node_modules", "__pycache__", "dist", ".terraform"}


MODULE_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"}


def stem(path):
    """The path without its final extension (dotfiles keep their name), case unchanged."""
    head, tail = os.path.split(path)
    base = os.path.splitext(tail)[0] or tail      # ".nvmrc": no extension to strip
    return "/".join(p for p in (head, base) if p)


def key(path):
    """Group key: extension-less for JS/TS modules, the full path otherwise; lowercased."""
    return (stem(path) if os.path.splitext(path)[1].lower() in MODULE_EXT else path).lower()


def groups(paths):
    """{key: sorted paths} for every key reached by two spellings that differ only by case."""
    by = {}
    for p in paths:
        p = p.replace(os.sep, "/").strip()
        if p:
            by.setdefault(key(p), set()).add(p)
    return {k: sorted(v) for k, v in sorted(by.items())
            if len({stem(p) if os.path.splitext(p)[1].lower() in MODULE_EXT else p for p in v}) > 1}


def tracked(root):
    try:   # CI only (--git): coding agents do not run Git
        out = subprocess.run(["git", "-C", root, "ls-files", "-z"], check=True, capture_output=True).stdout
        return [p for p in out.decode("utf-8", "surrogateescape").split("\0") if p]
    except (OSError, subprocess.CalledProcessError):
        return None


def walk(root):
    out = []
    for dp, dns, fns in os.walk(root):
        dns[:] = sorted(d for d in dns if d not in SKIP_DIRS)
        rel = os.path.relpath(dp, root)
        for f in sorted(fns):
            out.append(f if rel == "." else os.path.join(rel, f).replace(os.sep, "/"))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", default=REPO, help="repository root (default: this script's repository)")
    ap.add_argument("--paths", help="file with one path per line (instead of git ls-files / a directory walk)")
    ap.add_argument("--root", action="append", default=[], help="only paths under this prefix (repeatable)")
    ap.add_argument("--allow", action="append", default=[], help="accepted group key (lowercase, no extension)")
    ap.add_argument("--git", action="store_true", help="tracked paths from git ls-files (CI); default walks the tree")
    a = ap.parse_args(argv)
    if a.paths:
        with open(a.paths) as fh:
            paths, source = [l.rstrip("\n") for l in fh], a.paths
    else:
        if a.git:
            paths, source = tracked(a.repo), "git ls-files"
            if paths is None:
                print("ERROR git ls-files failed", file=sys.stderr)
                return 2
        else:
            paths, source = walk(a.repo), "directory walk"
    roots = [r.rstrip("/") + "/" for r in a.root]
    if roots:
        paths = [p for p in paths if any(p.startswith(r) for r in roots)]
    found = groups(paths)
    allowed = set(a.allow)
    bad = {k: v for k, v in found.items() if k not in allowed}
    stale = sorted(allowed - set(found))
    for k, v in found.items():
        print(f"{'ALLOWED' if k in allowed else 'COLLISION'} {k}: {', '.join(v)}")
    for k in stale:
        print(f"STALE-ALLOW {k}: no longer collides; remove it from the allowlist")
    print(f"{len(paths)} path(s) from {source}; {len(found)} group(s), {len(bad)} not allowed, {len(stale)} stale allow")
    return 1 if bad or stale else 0


if __name__ == "__main__":
    sys.exit(main())
