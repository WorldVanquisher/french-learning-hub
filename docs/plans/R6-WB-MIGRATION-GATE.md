# R6-WB-002: migration gate — decision page

Status: implemented with the recommended default (**按推荐，待 owner 确认**). Lane: workbooks,
run R6-20261122, base 9f09c6f. Reproduction: R6-WB-001 (below). Implementation: R6-WB-003/004.

## Problem

`sqlite.Open` applies every pending migration on every start. On the base tree a server started on a
synthetic database at 021 holding three learning entries applied `022_vocabulary.sql` with no backup
and no log line (R6-WB-001, real run, `scripts/validation/migration/gate_rehearsal.py repro`). The
same happens for `cmd/listening-pull` (systemd timer example) and `cmd/semantic-index`, which open the
daily database too. `docs/plans/VOC-VOCABULARY.md` asks for a backup first; nothing enforced it.
The daily wrapper takes a backup before `up` since R6-REL-033 (reported-by-release), but `go run
./cmd/server`, a hand-run container, the listening timer and every other entry point do not.

## Rule (as implemented)

When `Open` finds pending migrations:

| Database | Pending | Result |
| --- | --- | --- |
| new file, or tables without any row (only `schema_migrations`/`sqlite_sequence` may have rows) | any | applied, as before |
| any | none | opened, as before (nothing to decide) |
| holds learner data (≥1 row in any other table) | ≥1 | **refused**, unless one of the two below |
| … with `FLH_MIGRATE=apply` | ≥1 | applied; one log line says no backup was checked |
| … with a matching backup marker | ≥1 | applied; one log line names the backup |

- "Holds learner data" is decided by rows, not by tables: a migrated but empty database (smoke tests,
  fresh Compose volumes, demo builds) is not gated; there is nothing to lose.
- `FLH_MIGRATE`: unset or empty = gate; `apply` = apply; anything else is a startup error (fail closed,
  no silent fallback).
- **Backup marker**: `<DB_PATH>.migrate-backup.json` beside the database (inside the data directory, so
  a container sees it), format `flh-migrate-backup-marker/v1`:
  `{"format", "db": "app.db", "backup": "<backup dir basename>", "created_at", "ledger_count",
  "ledger_last", "integrity": "ok", "files": {"app.db": "<sha256>", "app.db-wal": "<sha256>"}}`
  (`-wal` only when it existed and was non-empty; `-shm` is never compared — it is an index SQLite
  rebuilds). It "matches the current database" when, **before SQLite opens the file**, the database and
  WAL bytes hash to exactly the recorded values. Equal bytes mean the backup it names is a byte copy of
  what is about to be migrated. Any later write makes it stale; it never has to be deleted.
- The marker is written only by `go run ./cmd/flh-migrate mark-backup -db DB -backup DIR`, which first
  checks the backup: `SHA256SUMS` lists `app.db`, every listed file hashes to its line,
  `PRAGMA integrity_check` on a scratch copy is `ok`, and the backup's `app.db`(+`-wal`) bytes equal the
  live database's. Then it writes the marker 0600. The daily wrapper may write the same JSON itself
  after its own verified backup (contract for release: NOTES-FOR-release.md, R6-WB-005).
- Refusal: `Open` returns `*sqlite.MigrationRefusedError`. Its message names the database, the pending
  migrations and the exact commands:

      bash scripts/daily/flh-daily.sh backup        # daily Compose instance; or stop the server and copy app.db*
      go run ./cmd/flh-migrate mark-backup -db <DB_PATH> -backup <BACKUP_DIR>
      # then start again; or, to migrate without the check, start once with FLH_MIGRATE=apply

- `cmd/server` on a refusal stays up in a **blocked mode** instead of exiting (a restart loop in
  Compose would hide the message): `/healthz` 200, `/readyz` (and `/api/readyz`) 503
  `{"status":"not_ready","reason":"migration_backup_required"}`, every other request 503 with the same
  reason; the refusal is logged once at start. Nothing was migrated; the database was only read.
- `cmd/listening-pull`, `cmd/semantic-index` exit non-zero with the same message (they must not
  migrate the daily database either).

## Options considered

| | Default | Pros | Cons |
| --- | --- | --- | --- |
| **A (recommended, implemented)** | gate on | protects the daily database on every entry point; new/empty databases unchanged; one env var to opt out | every non-wrapper upgrade of a real database needs one extra step; scripts that upgrade a populated database must set `FLH_MIGRATE=apply` or mark a backup |
| B | gate off (`FLH_MIGRATE=auto` default; `require-backup` opt-in) | zero behaviour change | the problem stays for every path except the wrapper |
| C | warn only (log line, still migrate) | visible, no extra step | the 022 case still happens; a log line nobody reads |
| D | refuse and exit | simplest code | `/readyz` cannot answer; Compose restart loop |

Trade-off for A: a populated-database upgrade path outside the wrapper (release rehearsals, the
migration validation scripts) must pass `FLH_MIGRATE=apply`. Checked in this lane: which suites start a
server on a populated database at an older ledger (R6-WB-003 validation notes).

Default if the owner does not answer: A stays. To revert to B, change `migratePolicyFromEnv`'s empty
case to `MigrateApply` (one line in `internal/storage/sqlite/migrate_gate.go`) and keep the tests of the
explicit modes.

## What it does not do

- No migration number taken; no schema change; the marker is a file, not a table.
- It does not take a backup itself (a server must not copy its own live database; FLH-73 showed a copy
  during writes loses rows) and does not delete or rotate markers.
- No cross-check that a backup is stored off-machine; the marker proves a verified copy existed at
  the moment of the upgrade, nothing more.
- Concurrency: the hash is taken before open; a writer that changes the database between that moment
  and the migration is not detected (single-writer daily use; the wrapper stops the service first).
