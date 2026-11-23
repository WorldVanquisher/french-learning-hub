# R6 baseline acceptance on main 9f09c6f (R6-REL-001 … R6-REL-008)

The post-merge checks that #157, #173 and #175 asked for and that had no record on main. Every run below
used the **baseline tree** (commit `9f09c6fc6aedeb04e865e9b118383b98b2ba7c25`, tree id
`42c0e7c2c873ce6bd9aa5c09d60ddca72921db5f` computed without Git, 2058 files), copied from the release
lane's worktree before its first edit — not the lane's changes. The one exception is R6-REL-007, which
needed a fix to the rehearsal script itself (stated there).

Host for every "real run": Arch Linux x86_64, kernel 7.2.14, 8 CPUs, Docker 29.9.3, Node **22.23.5**
(official tarball, SHASUMS256 checked), Go **1.26.5** (`GOTOOLCHAIN`; the host's own Go is 1.27.3 and was
not used), Python 3.14.9. Browser runs name their container and Chromium below. Raw logs and JSON are in
the release handoff (`~/flh-handoff/R6-20261122/release/evidence/`, sealed with the checkpoints).

## Results

| ID | Check | Result | Evidence label |
|---|---|---|---|
| R6-REL-001 | `make verify` | exit 0: gofmt clean, 25 Go packages ok, vet ok, 4 binaries built; vitest 86 files 839/839; production build ok | real run |
| R6-REL-002 | `python3 -B scripts/ci/python_suites.py --hermetic --json` | 6/6 PASS, 749 ran, 38 skipped, 1 expected failure, 0 trapped calls | real run |
| R6-REL-003 | #173 workspace browser checks (the workspace-ui lane's `nav`, `evidence`, `narrow`, `portal`, `visual` scripts, unchanged) on the FLH-034 seeded stack | 152/152 (46 + 35 + 13 + 40 + 18) | browser: `flh-fe-browser:d1118`, Chromium 156.0.8078.79, playwright-core 1.49.1; 1280×800 and 390×844 (narrow: 320/390/768/1280), English and 简体中文 |
| R6-REL-004 | #175 Vocabulary (`scripts/validation/vocabulary/walkthrough.py`, plus a desktop-zh combination and keyboard Remove / source Open / Back) | 54/54: save, keyboard Remove moves focus to the next term's heading, Back from the source returns focus to its button — in all four combinations | browser: Playwright 1.49.1 Chromium in `node:22-bookworm-slim`; 1280×900 and 320×640; en, zh-CN |
| R6-REL-005 | #157 packaged browser: `browser_check.sh --browser-container`, `failure_probe.sh` | acceptance PASS (smoke 36/0; teardown own resources only; daily instance unchanged); failure probe PASS (12 checks); v1_rehearsal self-tests 15 OK; wrapper tests 0 failures | real run; browser: `node:22-bookworm-slim@sha256:d649c27d…` + Debian chromium |
| R6-REL-006 | public-demo workflow: flh079 self-tests, `run.py --require-browser`, `failure_probe.py` | 25 OK; OVERALL PASS 259/0 (8 stages); probe PASS (assertion and interrupt) | browser: `flh-fe-browser:d1118`, Chromium 156 |
| R6-REL-007 | `upgrade_021/rehearse.py` (synthetic) | **failed on main** at `fixture` ("fixture ledger ends at 022_vocabulary.sql"); after the fix: build, populate, fixture, backup, upgrade, notebook, scripts, conflict, rollback, reupgrade PASS; old-server NOT RUN | real run |
| R6-REL-008 | `flh-daily.sh` backup → restore on an isolated Compose project | 18/18 PASS; `cutover_edges.py` 18/18 (hot copy kept 238 of 269 committed rows) | real run |

## Differences from the owner's 2026-11-22 numbers

- **Python suites, skipped 38 vs 39.** Ran is identical (749; per suite 18 / 127 / 140 / 291 / 35 / 138).
  Here: private-staging 2 (the two Compose-render tests, because `--hermetic` traps `docker`), extraction 7
  (`TINY_SFT`), speaking 29 (18 + 5 NumPy/PyAV, 6 torch). The owner's per-suite skips were not recorded,
  so the extra skip cannot be attributed; rerunning with `--json` on that machine would settle it.
- Go, vitest and the build match exactly.

## R6-REL-007: the defect and the fix

`#175` added `022_vocabulary.sql`. The rehearsal builds the current server, populates a database, and
converts it to the 020 shape by removing 021 only; the ledger then still ended at 022 and the fixture
stage failed, so the 020 → 021 rehearsal could no longer run on main. The script now rehearses 020 → head:
the conversion also drops the (empty) tables of migrations after 021 and their ledger rows, and the
upgrade comparison accepts only new, empty tables that a later migration creates. Three unit tests
(`LaterMigrations` in `scripts/release/test_upgrade_021_options.py`) cover it.

## R6-REL-007: old-server stage (owner-only)

The old-server stage needs a server built from the commit **before** 021 — `45be549` (not `c53b42c`).
Agents run no Git, so this is for the owner, on any checkout:

```bash
git -C ~/workspace/french-learning-app rev-parse --verify 45be549^{commit}        # must resolve
git -C ~/workspace/french-learning-app ls-tree --name-only 45be549 migrations/ | tail -1
#   expect migrations/020_mock_exams.sql (no 021)
git -C ~/workspace/french-learning-app worktree add --detach "$HOME/flh-old-45be549" 45be549
(cd "$HOME/flh-old-45be549" && GOTOOLCHAIN=go1.26.5 GOFLAGS=-buildvcs=true go build -trimpath -o "$HOME/flh-old-server-45be549" ./cmd/server)
git -C ~/workspace/french-learning-app worktree remove "$HOME/flh-old-45be549"
# from a checkout of merged main (with the R6 rehearsal fix):
python3 -I scripts/release/upgrade_021/rehearse.py "$HOME/flh-rehearsal-$(date -u +%Y%m%dT%H%M%SZ)" \
  --old-server "$HOME/flh-old-server-45be549"
# expect: old-server PASS (fresh ledger 001-020; the restored database reads 200 with its ledger unchanged)
```

## Not run here

- R6-WB-012 (the workbooks lane's own Vocabulary browser run): that lane is not open this round.
- The workspace lane's `actions_inventory` diff and its combined-stack `vocab_check` (Vocabulary is
  covered by R6-REL-004).
- Anything on GitHub Actions: these are local runs of the same entry points.

All results: lane tree; rerun on merged main needed.
