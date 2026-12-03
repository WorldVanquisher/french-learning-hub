#!/usr/bin/env bash
# R6-DEM-008 regression test: a mechanical artifact is packaged as BLOCKED, never refused.
#
#   bash scripts/demo/flh076/test_package_blocked.sh /abs/new/work/dir
#
# Builds a mechanical artifact from this tree (flh-prepare build: synthetic fixtures, mechanical
# vectors, no network), packages it with package.sh and checks:
#   - package.sh exits 0 and names the package ...-BLOCKED (before the fix it refused every
#     mechanical artifact: its public-copy validation used `go run`, which turns the BLOCKED exit 3
#     into 1, and accepted only 0);
#   - RELEASE.json says BLOCKED and holds only public fields;
#   - the packaged validate-release.sh exits 3 (BLOCKED), as docs/PUBLIC_DEMO.md and
#     check_package.sh expect;
#   - a second run into the same --out is refused (exit 2) and leaves the package unchanged.
# Loopback-free, Git-free; writes only inside WORK. Exit 0 only if every check passed.
set -uo pipefail
WORK=${1:?usage: test_package_blocked.sh /abs/new/work/dir}
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
case "$WORK" in /*) ;; *) echo "refused: work dir must be absolute" >&2; exit 2 ;; esac
case "$WORK/" in "$REPO"/*) echo "refused: work dir must be outside the repository" >&2; exit 2 ;; esac
[ ! -e "$WORK" ] || { echo "refused: $WORK exists" >&2; exit 2; }
mkdir -p "$WORK"
FAILED=0
note() { echo "$*" | tee -a "$WORK/results.txt"; }
check() { if eval "$2"; then note "PASS $1"; else note "FAIL $1"; FAILED=1; fi; }

(cd "$REPO" && go run ./scripts/demo/flh073/prepare build -out "$WORK/artifact") > "$WORK/prepare.log" 2>&1
check "mechanical artifact built" '[ -f "$WORK/artifact/manifest.json" ]'

bash "$REPO/scripts/demo/flh076/package.sh" --artifact "$WORK/artifact" --revision test --label t \
  --out "$WORK/out" > "$WORK/package.log" 2>&1
rc=$?
PKG="$WORK/out/flh-public-demo-t-BLOCKED"
check "package.sh exits 0 for a mechanical artifact (got $rc)" '[ "$rc" = 0 ]'
check "the package is named ...-BLOCKED" '[ -d "$PKG" ] && [ ! -e "$WORK/out/flh-public-demo-t" ]'
check "package.sh reports a BLOCKED package" 'grep -q "^BLOCKED package: " "$WORK/package.log"'
check "RELEASE.json release_status is BLOCKED" \
  'python3 -I -c "import json,sys; sys.exit(0 if json.load(open(sys.argv[1]))[\"release_status\"] == \"BLOCKED\" else 1)" "$PKG/RELEASE.json"'
check "RELEASE.json and provenance hold only public fields" \
  'python3 -I "$REPO/scripts/demo/flh076/public_provenance.py" check "$PKG" > "$WORK/public-fields.txt" 2>&1'
(cd "$PKG" 2>/dev/null && ./validate-release.sh) > "$WORK/validate-release.log" 2>&1
vrc=$?
check "the packaged validate-release.sh exits 3 (BLOCKED; got $vrc)" '[ "$vrc" = 3 ]'

before=$(cd "$WORK/out" && find . -type f -exec sha256sum {} + 2>/dev/null | LC_ALL=C sort | sha256sum)
bash "$REPO/scripts/demo/flh076/package.sh" --artifact "$WORK/artifact" --revision test --label t \
  --out "$WORK/out" > "$WORK/package-again.log" 2>&1
again=$?
after=$(cd "$WORK/out" && find . -type f -exec sha256sum {} + 2>/dev/null | LC_ALL=C sort | sha256sum)
check "a second package into the same --out is refused (exit 2; got $again)" '[ "$again" = 2 ]'
check "the refused run changed nothing" '[ "$before" = "$after" ]'

if [ "$FAILED" = 0 ]; then note "BLOCKED PACKAGE TEST PASSED"; else note "BLOCKED PACKAGE TEST FAILED"; fi
exit "$FAILED"
