# R6 platform audit: entry points that need Linux (R6-REL-018)

Scope: the commands the release, CI and daily-use documents tell people to run. Method: a static search of
`scripts/ci`, `scripts/release`, `scripts/daily`, `scripts/validation/{v1_rehearsal,flh094}`,
`scripts/demo/flh034`, `deploy/aws/private-staging/staging/tools`, `tools/{extraction,workbooks}` for
Linux/POSIX-only calls (`os.wait4`, `os.killpg`, `start_new_session`, `fcntl`, `os.geteuid`, `/proc`) and
GNU-only shell flags (`stat -c`, `date -d`, `realpath -m`, `df -B1`, `mapfile`, `sha256sum`, `sed -i`
without a suffix). Nothing was run on Windows or macOS; "fails" below is read from the code, not observed.
Fixing is not part of R6 (the item asks for the list).

| Entry point | Linux-only part | Windows | macOS (BSD tools) | Alternative |
|---|---|---|---|---|
| `scripts/ci/python_suites.py` | `os.wait4` for CPU time and peak RSS (line 129) | fails at the first suite (`AttributeError`) | works (`ru_maxrss` already scaled for darwin) | `subprocess.run` + `resource.getrusage(RUSAGE_CHILDREN)` deltas where `resource` exists, `None` (shown as `-`) elsewhere |
| `scripts/release/anonymous_probe.py` (new) | `start_new_session`, `os.killpg` | fails | works | `proc.terminate()`; the server has no children |
| `scripts/release/upgrade_021/rehearse.py` | `start_new_session` | fails | works | as above |
| `scripts/ci/flh046/qdrant_regression.py` | `os.killpg`, `start_new_session`, SIGHUP | fails | works | CI-only (Linux runner); document |
| `scripts/release/bundle_cleanup.py` | `fcntl.flock` | fails at import | works | `msvcrt.locking`, or document Linux-host only (it runs on the staging host) |
| `scripts/release/restore_write_check.py`, `diagnose.py` | `os.geteuid` | fails | works | runs on the NAS/host after a restore; document Linux-host only |
| `scripts/demo/flh034/proc_guard.py` | process start time from `/proc` or `ps` | refuses (by design: "Linux or macOS") | works | already documented (FLH-036) |
| `tools/extraction/scripts/model_readiness.py`, `service_bench.py` | `os.wait4`, `/proc/cpuinfo` | fails | `/proc` missing: fails | GPU/host tooling; document Linux-host only |
| `scripts/daily/flh-daily.sh` | `stat -c`, `df -P -B1`, `mapfile`, `sha256sum` | needs WSL | fails (`stat -c`, `df -B1`, bash 3.2 has no `mapfile`) | daily use is the NAS (Linux): document; or `stat -f` / `gstat` branches |
| `scripts/release/smoke.sh`, `integration_battery.sh`, `disk_preflight.sh` | `realpath -m`, `mapfile`, `stat -c` | needs WSL | fails without GNU coreutils | `python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))'`; `brew install coreutils bash` |
| `scripts/validation/v1_rehearsal/*.sh`, `scripts/validation/flh094/test_wrapper.sh` | `realpath -m`, `stat -c`, `date -u -d @N`, `sed -i`, `ulimit -f` | needs WSL | fails | CI is Linux; document GNU coreutils as a prerequisite |
| `Makefile` (`make verify`) | none found (`mktemp -d`, `gofmt`, `go`, `npm`) | works in Git Bash / WSL; `web/` additionally needs the case-collision fix (R6-DEM-001) | works, except the same case collisions | — |
| `web/` typecheck, build, tests | two case-only filename collisions (`RecordStage`, `TutorSessions`) | fails (owner, 2026-11-22: 5 typecheck errors, 17/86 test files) | fails on a default case-insensitive volume | rename (R6-DEM-001); CI gate R6-REL-011 stops new pairs |

## Recommendation

1. Say it once in `docs/RELEASE.md` (owner-approved text): release, daily and validation scripts need Linux
   with GNU coreutils and bash ≥ 4 (WSL on Windows); macOS needs `brew install coreutils bash`.
2. Make `python_suites.py` portable first (small, and it is the documented CI entry point): fall back when
   `os.wait4` is missing; a unit test with `wait4` deleted from `os`.
3. Leave host-only tools (bundle cleanup, restore write check, model readiness) Linux-only and say so in
   their docstrings.

Evidence label: static reading of the lane tree; not executed on Windows or macOS.
