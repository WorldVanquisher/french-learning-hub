# Release packaging and operations

Contract for first-run truthfulness, image and Compose packaging, health/readiness, release smoke and rehearsals, `flh-daily.sh up`.
Moved unchanged from `AGENTS.md` (lines 319–321, 336–368, 390–392 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## v1.0 release verification

- `docs/QUICKSTART.md` is the maintained first-run path and must remain truthful
  about default-disabled extraction/embedding capabilities and fresh-database
  limits.

## v1.0 personal-use release packaging

- `Dockerfile` and `compose.yaml` build one image containing the Go server and the
  built workbench. The build context is an allowlist `.dockerignore`; base images
  are pinned by digest; builds use `npm ci` and verified Go modules. Images
  contain no `.env`, credentials, or databases.
- `cmd/server -web-dir <dir>` serves the workbench at `/` and `/assets/`, the API
  under `/api` with the prefix stripped, and every root API route unchanged.
  Without the flag the server is API-only. There is no SPA fallback.
- `/healthz` is liveness only; `/readyz` is bounded SQLite readiness: ping plus a
  write probe that writes nothing (`DELETE … WHERE 0` inside `BEGIN IMMEDIATE`/
  `ROLLBACK`); a read-only
  database is `503 not_ready` with `reason: storage_read_only` (public demo:
  ping only). Every 5xx logs one `request failed:` line (route pattern, status,
  `X-Request-Id`; never content).
- Compose binds `127.0.0.1` only, fixes container `PORT`/`DB_PATH`, forwards only
  listed provider variables with existing defaults, and mounts `FLH_DATA_DIR`
  (default `data/release`). `docs/RELEASE.md` owns start/stop, backup/restore,
  and migration-rollback limits.
- `bash scripts/release/smoke.sh WORK_DIR` is the local release smoke. It uses
  image `flh-smoke:<id>`, project `flh-smoke-<id>`, free loopback ports and its
  own data directory. Inherited Compose variables are removed and providers are
  disabled. It never builds, starts or removes the daily project or
  `french-learning-hub:local`, and it always tears down.
- `python3 -I scripts/release/upgrade_021/rehearse.py WORK_DIR` rehearses
  020 → 021 and its rollback on disposable copies only (RELEASE.md).
- `scripts/release/disk_preflight.sh` runs before the smoke and the packaged
  browser check: exit 3 (BLOCKED) when the work directory, `TMPDIR` or Docker's
  root lacks room. It writes only its own probe file and never cleans others'.
- `python3 -I scripts/release/restore_write_check.py DATA_DIR [--uid N --gid N]`
  runs after a restore and before the service starts (RELEASE.md Restore and
  independent backup check, `flh-daily.sh restore`): `/readyz` passes on an
  `app.db` the service may not write, while the first write fails. It writes
  only inside a rolled-back transaction; run as another user it judges mode
  bits and skips that probe.

## R6 release lane (opt-in sign-in, route inventory, release checks)

- `flh-daily.sh up` stops the service and takes a verified backup before an image would apply pending
  migrations, then records it in `app.db.migrate-backup.json` for the migration gate; keep that path
  when changing `up`.

## Request limits

- Every write route has a line in `bodyLimits` (`internal/transport/http/body_limit.go`); a test fails
  without one. A larger body answers 413. A route's own smaller limit stays. The listener bounds request
  headers to 10 s and idle connections to 60 s, independently of the configurable read timeout.

## Try-out instance (`scripts/release/tryout.py`)

- A throwaway instance for looking at the working tree: server and Vite dev server on
  `127.0.0.1` only (never port 8080, 5173 or 8765), a new database in a temporary
  directory (`--keep` takes only a new or empty directory outside the repository), every
  provider disabled, and a fixed child environment, so no setting, key or `.env` reaches
  the server or the workbench. It uses no Docker, installs and downloads nothing.
- Samples go in through the HTTP API only, from `tryout_seed.py`, which accepts exactly
  `http://127.0.0.1:PORT`, follows no proxy or redirect, writes only into an empty server
  and calls no route that asks a provider.
- Stopping, or either child exiting, stops both and deletes the temporary directory.
