# Upgrade and rollback rehearsal without Docker

Rehearses what `scripts/daily/flh-daily.sh` does to the database around an upgrade, with the two
versions' server binaries run directly. It needs Go (to build the binaries), `sqlite3`, `sha256sum` and
Python 3, starts no container, and touches only the work directory you give it (new, outside the repository).

```bash
# 1. the old and new binaries (the old one from an extracted release: git archive vX | tar -x -C DIR)
(cd OLD_SRC && go build -o ../old-server ./cmd/server && go build -o ../old-migrate ./cmd/flh-migrate)
go build -o new-server ./cmd/server && go build -o new-migrate ./cmd/flh-migrate
# 2. a database written by the OLD version, with rows in every table (it is only copied)
# 3.
bash scripts/validation/upgrade_nodocker/rehearse.sh old-server old-migrate new-server new-migrate SEED_DB WORK_DIR [BASE_PORT]
```

It checks, and prints PASS/FAIL for each: the old server opens the seed; the new server **refuses** to
migrate without a backup record; backup (copy, `integrity_check`, `SHA256SUMS`) and `flh-migrate mark-backup`;
the upgrade (ledger, every old table unchanged row by row, the new tables empty); whether the **old server can
open the migrated database**; restore of the backup (old server opens it, every table equals the seed, the
replaced directory is kept); and that a second upgrade after the restore is refused until backed up again.
It uses ports `BASE_PORT` to `BASE_PORT+3` (default 18680) on 127.0.0.1. Exit 0 only when every check passed.
The step numbers and ledger count (22 applied before) are those of the v1.4.1 → 026 rehearsal.

- `snapshot.py`: per-table row counts and content hashes; `compare A B` fails when an old table differs.
- `serve_probe.py`: starts a server binary on a database for a few seconds, prints `/readyz`, stops it.
- `test_snapshot.py`: `python3 -B -m unittest discover -s scripts/validation/upgrade_nodocker`.

The Docker half (the wrapper's own `up`, `restore`, image tags) is not covered here; it needs Docker.
