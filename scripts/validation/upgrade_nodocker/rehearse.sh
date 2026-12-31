#!/bin/bash
# Upgrade-and-back rehearsal WITHOUT Docker (F27A-002). Does what scripts/daily/flh-daily.sh does around the
# database, with the server binaries run directly: verified backup (copy, integrity_check, SHA256SUMS), the
# backup marker for the migration gate, the upgrade, then both ways back. It touches only WORK.
#
#   bash scripts/validation/upgrade_nodocker/rehearse.sh OLD_SERVER OLD_MIGRATE NEW_SERVER NEW_MIGRATE SEED_DB WORK [BASE_PORT]
#
# OLD_* are the previous release's binaries (go build ./cmd/server ./cmd/flh-migrate from its source),
# NEW_* this checkout's; SEED_DB is a database written by the OLD version (it is only copied).
# WORK must not exist yet. BASE_PORT (default 18680) and the next three ports are used on 127.0.0.1.
# Exit 0 only when every check passed.
set -euo pipefail
[ $# -ge 6 ] || { sed -n 2,11p "$0" >&2; exit 2; }
OLD_SERVER=$1 OLD_MIGRATE=$2 NEW_SERVER=$3 NEW_MIGRATE=$4 SEED=$5 WORK=$6 PORT=${7:-18680}
HERE=$(cd "$(dirname "$0")" && pwd -P)
[ ! -e "$SEED-wal" ] || { echo "SEED has a -wal file; checkpoint it (sqlite3 SEED 'PRAGMA wal_checkpoint(TRUNCATE)') first: cp copies only app.db" >&2; exit 2; }
[ ! -e "$WORK" ] || { echo "WORK exists: $WORK" >&2; exit 2; }
mkdir -m 700 "$WORK" "$WORK/data"
D="$WORK/data"
py() { python3 -I -B "$HERE/$1" "${@:2}"; }
fail=0
check() { # check DESCRIPTION COMMAND...
  local d=$1; shift
  if "$@"; then echo "PASS  $d"; else echo "FAIL  $d"; fail=1; fi
}
ledger() { sqlite3 -readonly "$1" "SELECT COUNT(*) || ' applied, last ' || MAX(name) FROM schema_migrations"; }
step() { printf '\n== %s\n' "$*"; }

step "0. the v1.4.1-era database (copy of the seed)"
cp -a "$SEED" "$D/app.db"
sqlite3 -readonly "$D/app.db" 'PRAGMA integrity_check;' | grep -qx ok
py snapshot.py "$D/app.db" --json > "$WORK/before.json"
py snapshot.py "$D/app.db" | tee "$WORK/before.txt"
echo "tables: $(grep -c . "$WORK/before.txt")  empty tables: $(awk '$2==0' "$WORK/before.txt" | wc -l)"
echo "ledger: $(ledger "$D/app.db")"
cp -a "$D/app.db" "$WORK/before.db"   # reference copy for comparisons

step "1. old server opens it (baseline)"
check "old server /readyz 200" py serve_probe.py "$OLD_SERVER" "$D/app.db" "$PORT"
py snapshot.py compare "$WORK/before.db" "$D/app.db" | tail -1

step "2. new server WITHOUT a backup record must refuse (the gate)"
cp -a "$D/app.db" "$WORK/gate.db"
gate_out=$(py serve_probe.py "$NEW_SERVER" "$WORK/gate.db" "$((PORT+1))" || true); echo "$gate_out"
if grep -q '/readyz: 503.*migration_backup_required' <<< "$gate_out"; then echo "PASS  refused (503 migration_backup_required)"; else echo "FAIL  new server did not refuse with migration_backup_required"; fail=1; fi
check "refused database unchanged (ledger still 22)" test "$(sqlite3 -readonly "$WORK/gate.db" 'SELECT COUNT(*) FROM schema_migrations')" = 22
"$NEW_MIGRATE" status -db "$WORK/gate.db" || true

step "3. backup, as flh-daily.sh backup does (stopped service: copy, integrity_check, SHA256SUMS)"
umask 077
B="$D.backups/flh-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p -m 700 "$D.backups"; mkdir -m 700 "$B"
cp -a "$D/app.db" "$B/app.db"
[ "$(sqlite3 -readonly "$B/app.db" 'PRAGMA integrity_check;')" = ok ]
(cd "$B" && sha256sum app.db* > SHA256SUMS && cat SHA256SUMS)
"$NEW_MIGRATE" mark-backup -db "$D/app.db" -backup "$B"
"$NEW_MIGRATE" status -db "$D/app.db" || true

step "4. upgrade: new server starts on the database and applies the pending migrations"
check "new server /readyz 200" py serve_probe.py "$NEW_SERVER" "$D/app.db" "$((PORT+1))"
echo "ledger now: $(ledger "$D/app.db")"
echo "new ledger rows:"; sqlite3 -readonly "$D/app.db" "SELECT name FROM schema_migrations WHERE name > '022' ORDER BY name"
step "4b. every old table: same rows; new tables"
check "old tables unchanged" py snapshot.py compare "$WORK/before.db" "$D/app.db"
for t in content_error_reports saved_phrases saved_phrase_events; do
  check "$t exists and is empty" test "$(sqlite3 -readonly "$D/app.db" "SELECT COUNT(*) FROM $t")" = 0
done
check "integrity_check ok" test "$(sqlite3 -readonly "$D/app.db" 'PRAGMA integrity_check;')" = ok
cp -a "$D/app.db" "$WORK/upgraded.db"

step "5. write something with the new version (what a rollback would lose)"
sqlite3 "$D/app.db" "INSERT INTO saved_phrases (phrase,phrase_key,sentence,sentence_key,source_kind,source_id,source_position,created_at) VALUES ('depuis','depuis','J''habite ici depuis trois ans.','j habite ici depuis trois ans','reading',1,'p1','2026-12-31T00:00:00Z')"
echo "saved_phrases rows: $(sqlite3 -readonly "$D/app.db" 'SELECT COUNT(*) FROM saved_phrases')"

step "6. ROLLBACK QUESTION: can the OLD server open the database the new one already migrated?"
cp -a "$D/app.db" "$WORK/oldonnew.db"
"$OLD_MIGRATE" status -db "$WORK/oldonnew.db" || true
if py serve_probe.py "$OLD_SERVER" "$WORK/oldonnew.db" "$((PORT+2))"; then echo "ROLLBACK VERDICT: the old server opens a migrated database (/readyz 200)"; else echo "ROLLBACK VERDICT: the old server does NOT open a migrated database; restore the backup"; fi
check "old tables unchanged after the old server ran on the migrated database" py snapshot.py compare "$WORK/before.db" "$WORK/oldonnew.db"
echo "ledger after the old server ran on it: $(ledger "$WORK/oldonnew.db")"
echo "extra tables the old server left alone: $(sqlite3 -readonly "$WORK/oldonnew.db" "SELECT group_concat(name) FROM sqlite_master WHERE type='table' AND name IN ('content_error_reports','saved_phrases','saved_phrase_events')")"

step "7. rollback by restore (flh-daily.sh restore: verify checksums, copy beside, integrity, swap, old server)"
(cd "$B" && sha256sum --quiet -c SHA256SUMS)
S="$D.restore-stage"; O="$D.before-restore"
mkdir -m 700 "$S"; cp -a "$B/app.db" "$S/app.db"
[ "$(sqlite3 -readonly "$S/app.db" 'PRAGMA integrity_check;')" = ok ]
mv "$D" "$O"; mv "$S" "$D"
check "old server /readyz 200 on the restored database" py serve_probe.py "$OLD_SERVER" "$D/app.db" "$((PORT+2))"
check "restored database equals the pre-upgrade one, table by table" py snapshot.py compare "$WORK/before.db" "$D/app.db"
check "restored ledger is the old 22" test "$(sqlite3 -readonly "$D/app.db" 'SELECT COUNT(*) FROM schema_migrations')" = 22
check "the replaced data directory kept the post-upgrade write" test "$(sqlite3 -readonly "$O/app.db" 'SELECT COUNT(*) FROM saved_phrases')" = 1

step "8. upgrade again after the restore (the stale-marker rule)"
ls "$D"/app.db.migrate-backup.json 2>/dev/null && echo "marker present after restore" || echo "no marker in the restored directory"
again_out=$(py serve_probe.py "$NEW_SERVER" "$D/app.db" "$((PORT+3))" || true); echo "$again_out"
if grep -q '/readyz: 503.*migration_backup_required' <<< "$again_out"; then echo "PASS  refused again until backed up (503 migration_backup_required)"; else echo "FAIL  new server was not refused after the restore"; fail=1; fi

echo; [ "$fail" = 0 ] && echo "ALL CHECKS PASSED" || echo "SOME CHECKS FAILED"
exit "$fail"
