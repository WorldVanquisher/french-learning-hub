#!/usr/bin/env bash
# Build the "link" negative control package for negative_controls.sh (R6-DEM-022).
#
#   bash scripts/validation/demo_candidate/make_link_control.sh ARTIFACT_DIR /abs/new/work/dir
#
# The link control needs a package that differs from a good one ONLY in the
# malformed-link handling, so that check_package.sh passes every stage except
# the browser's "a malformed link opens the start with a notice". The original
# control (main at 521279a, 2026-11-12) no longer fits: today's accept_matrix.mjs
# stops on screens that build lacks, before it reaches that check. This script
# makes a current one instead:
#   1. copies this tree (without node_modules, which is linked) into WORK/tree;
#   2. turns off the notice in that copy only (web/src/pages/KnowledgeLibrary.tsx,
#      `{demo && badLink ? (` -> `{demo && badLink && false ? (`), refusing unless
#      the line occurs exactly once;
#   3. packages ARTIFACT_DIR from the copy (scripts/demo/flh076/package.sh,
#      label link-control) into WORK/packages.
# The repository is never changed. Prints the control package's path last.
set -euo pipefail
ARTIFACT=${1:?usage: make_link_control.sh ARTIFACT_DIR /abs/new/work/dir}
WORK=${2:?usage: make_link_control.sh ARTIFACT_DIR /abs/new/work/dir}
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
case "$WORK" in /*) ;; *) echo "refused: WORK must be absolute" >&2; exit 2 ;; esac
case "$WORK/" in "$REPO"/*) echo "refused: WORK must be outside the repository" >&2; exit 2 ;; esac
[ ! -e "$WORK" ] || { echo "refused: $WORK exists" >&2; exit 2; }
[ -d "$REPO/web/node_modules" ] || { echo "refused: web/node_modules is missing (npm ci)" >&2; exit 2; }
mkdir -p "$WORK/tree"
(cd "$REPO" && tar --exclude=./web/node_modules --exclude=./web/dist --exclude=.git -cf - .) | tar -xf - -C "$WORK/tree"
ln -s "$REPO/web/node_modules" "$WORK/tree/web/node_modules"
F="$WORK/tree/web/src/pages/KnowledgeLibrary.tsx"
n=$(grep -c '{demo && badLink ? (' "$F" || true)
[ "$n" = 1 ] || { echo "refused: the malformed-link notice line occurs $n times (expected 1); update this control" >&2; exit 1; }
sed -i.orig 's/{demo && badLink ? (/{demo \&\& badLink \&\& false ? (/' "$F"
rm -f "$F.orig"
grep -q '{demo && badLink && false ? (' "$F" || { echo "refused: the control edit did not apply" >&2; exit 1; }
bash "$WORK/tree/scripts/demo/flh076/package.sh" --artifact "$ARTIFACT" --revision link-control --label link-control \
  --out "$WORK/packages" > "$WORK/package.log" 2>&1 || { tail -5 "$WORK/package.log" >&2; exit 1; }
ls -d "$WORK"/packages/flh-public-demo-link-control*/ | head -1
