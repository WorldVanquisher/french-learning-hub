# FLHX-OPS: newer-database reporting and operator tooling (FLHA-20261125, lane migops)

Base `9df1713b6d52`. All results: real run, Arch Linux, go1.26.5, Python 3.14.9, sqlite3 3.54.1;
synthetic databases in temporary folders only; lane tree, rerun on merged main needed.

The gate's decisions, exit codes and defaults are unchanged. A newer database (a ledger name this
program or checkout does not ship) is reported, never refused. No migration, route or dependency
was added.

| ID | What changed | Check | Before the fix | After |
| --- | --- | --- | --- | --- |
| FLHX-OPS-001 | `flh-migrate status` counts ledger rows and lists unknown names (`unknown`) | `go test ./internal/storage/sqlite ./cmd/flh-migrate -run FLHXOps001 -count=1` | failed | passed |
| FLHX-OPS-002 | a missing database lists every shipped migration as pending, `unknown` is `[]` | same, `-run FLHXOps002` | failed (`null`, `pending: 0`) | passed |
| FLHX-OPS-003 | the backup marker records the backup's own ledger | `go test ./internal/storage/sqlite -run FLHXOps003 -count=1` | failed | passed |
| FLHX-OPS-004 | opening a newer database logs one warning (no path, no row content) | same, `-run FLHXOps004` | failed | passed |
| FLHX-OPS-005 | `flh-daily.sh up` prints one stderr note naming unknown migrations | `bash scripts/validation/flh094/test_wrapper.sh <new empty dir>` | 2 failures | 0 failures |
| FLHX-OPS-006 | rehearsal step 8 covers a newer database with the built binaries | `python3 -I -B scripts/validation/migration/gate_rehearsal.py rehearse --server BIN --migrate BIN --work <new dir>` | base binaries: 21 PASS, 4 FAIL | 25 PASS, 0 FAIL |
| FLHX-OPS-007 | the suite runner works without `os.wait4` (`cpu_seconds`, `max_rss_mb` null) | `python3 -B -m unittest discover -s scripts/ci -p 'test_*.py'` | error (`AttributeError`) | passed |
| FLHX-OPS-008 | `FLH_MIGRATE` is an ordinary `EXCLUDED` entry | `python3 -I -B scripts/release/test_compose_forwarding.py` | passed even when a temporary copy no longer read `FLH_MIGRATE` | that copy fails; a copy forwarding it fails |

FLHX-OPS-007 was checked by removing the attribute on Linux; nothing was run on Windows.

Changed existing test: `scripts/release/test_compose_forwarding.py` (FLHX-OPS-008) drops
`EXCLUDED_WHEN_PRESENT`; its two assertions now use `EXCLUDED` alone.

Names from the ledger are database content. Text output and the warning quote a name holding a space
or a non-printable character; the wrapper keeps printable ASCII only (a name containing a newline
would be shown, and counted, as two).

`docs/validation/R6-PYTHON-SUITES.json` is not owned by this lane. FLHX-OPS-007 adds one test to the
`ci-runner` suite, so regenerate that file before a release (`scripts/release/suite_counts.py`).
