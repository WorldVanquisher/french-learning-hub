# R6 round report (2026-11-22, base 9f09c6f)

Round R6-20261122 opened two lanes, **release** and **extraction**; workbooks and demo-refresh were not
opened (owner override). AWS work was deferred by the owner, and the NAS has no Anthropic key. Nothing was
committed, pushed, merged, deployed or billed by an agent.

Base: commit `9f09c6fc6aedeb04e865e9b118383b98b2ba7c25`, tree `42c0e7c2c873ce6bd9aa5c09d60ddca72921db5f`
(computed without Git; owner check in `GIT-COMMANDS.md`). Toolchains for every run: Node 22.23.5, Go 1.26.5,
Python 3.14.9 (host), browsers in local containers (named in each record).

## Items

| Lane | done | prototype | blocked | owner-only | todo |
|---|---|---|---|---|---|
| release (R6-REL-000…050) | 45 | 1 (025 session gate) | 1 (027 CLI token patch: workbooks not open) | 4 (034–037, AWS deferred) | 0 |
| extraction (R6-EXT-001…050), reported-by-extraction | 46 | 0 | 0 | 4 (009, 033: Anthropic key; 035, 038: AWS deferred) | 0 |

## What changed (release lane)

- **Baseline acceptance on main** (R6-REL-001…009): `docs/validation/R6-BASELINE-ACCEPTANCE.md`.
  #157, #173 and #175 browser checks now have a post-merge record (36/0, 152/152, 54/54).
- **Defect found and fixed:** the 020 → 021 upgrade rehearsal failed on main since #175 added 022
  (R6-REL-007).
- **CI platform gates** (R6-REL-011…019): case-only path collisions, `.nvmrc` + `engines`, Go from
  `go.mod`, main runs never cancelled, no tracked bytecode, a Speaking NumPy/PyAV job, generated test counts.
  Audit of Linux-only entry points: `docs/validation/R6-PLATFORM-AUDIT.md`.
- **Pilot access** (R6-REL-021…029): `docs/validation/R6-ROUTES.json` (generated, drift-tested); anonymous
  probe — 33 of 75 private GET routes answer 2xx on an empty database, 48 after a synthetic day; an opt-in
  single-learner gate (`FLH_AUTH_MODE=session`, prototype) makes it 0 of 75. Decision sheet:
  `docs/validation/R6-AUTH-DECISION.md`.
- **Daily wrapper** (R6-REL-032/033): local transcription forwarding (extraction's patch) and an automatic
  verified backup before `up` applies pending migrations.
- **Tooling** (R6-REL-031/038): an offline release report on a baseline bundle (BLOCKED: no rollback bundle
  at 022 exists; owner-only gates), sealed-checkpoint indexing.

## Combined tree (release + extraction, Block E)

Combined = base + release final + extraction cp-050 (one shared file, `internal/transport/http/handler.go`,
merged cleanly by diff3) + extraction's release-file Anthropic patch. Real run on this host:

| Check | Result |
|---|---|
| `make verify` | PASS: 29 Go packages ok, vitest 839/839, build ok |
| `python3 -B scripts/ci/python_suites.py --hermetic` | 6/6 PASS, 810 ran (ci-runner 51, release 137, private-staging 146, extraction 303, workbooks 35, speaking 138) |
| `scripts/validation/flh094/test_wrapper.sh` | 108 PASS, 0 failures |
| anonymous probe, `--auth session --seed daily` | 0 of 75 answered 2xx |
| route inventory `-check` | current (132 routes) |
| packaged browser + failure probe | smoke 36/0; probe PASS |
| public demo (`flh079 run.py --require-browser`, `failure_probe.py`) | 259/0; probe PASS |
| shared-doc patch (`docs-integration.patch`) on the combined tree | applies; Python suites and `go test ./...` pass |

Two observations, neither a defect in the merged code: two `App.test.tsx` tests timed out once on an earlier
combination while the host's load average was 17 (9/9 on three reruns), and the first public-demo run failed
because the release lane's own container helper put Chromium's socket under a too-long TMPDIR (fixed in the
helper, rerun PASS).

## What the owner decides or runs

`OWNER-TODO.md` in the round's handoff directory, grouped as today / budget / decision; merge order in
`release/MERGE-ORDER.md`; commands in `release/GIT-COMMANDS.md`; the R7 post-merge checks in
`release/R7-REL-DRAFT.md`.

All results: lane tree or combined tree; rerun on merged main needed.

## Overnight batch 2 (2026-11-23, R6-REL-051…062)

The mastermind's review passed both lanes for release (merge release first, then extraction with its
on-release-tree patch). Batch 2 opened workbooks as well; demo-refresh stayed closed. The release lane carried
out the review's decisions 1–3 by recommendation (awaiting the owner's confirmation):

- **Sign-in** (R6-REL-051…053): the failed-sign-in limit is per client (it was global, so anyone could keep
  the owner out); documented in `docs/RELEASE.md` "Signing in"; Compose and `flh-daily.sh` forward
  `FLH_AUTH_*` (off by default) and mount the password file read-only (`compose.auth.yaml`).
- **CLAUDE.md** is the one line `@AGENTS.md` (R6-REL-054); **the Docker image** builds the workbench on
  Node 22.23.5, pinned by digest (R6-REL-055; local build and release smoke PASS).
- **Counts** regenerated and `suite_counts.py check --fresh` added (R6-REL-056); **wrapper** records the
  pre-upgrade backup for the workbooks migration gate and stops the old service first (R6-REL-059).

Real runs (Node 22.23.5, Go 1.26.5, Python 3.14.9):

| Check | Lane tree (R7-REL-001…009 subset) | Combined: release + extraction cp-060 + on-release-tree patch |
|---|---|---|
| `make verify` | PASS, 26 packages, vitest 839/839 | 29 packages ok; vitest 836/839 under load, rerun 839/839 |
| Python suites (hermetic) | 6/6 PASS, 804 ran | release FAILED on `EXTRACTOR_CONTRACT` (new in extraction batch 2, not forwarded) → forwarded by release → release suite PASS; other 5 PASS (824 ran in total) |
| wrapper `test_wrapper.sh` | 115/0 (118/0 after R6-REL-059) | 126/0 |
| anonymous probe | off 48/75 2xx; session 0/75 | session 0/75 |
| route inventory | current (132) | current (132) |
| upgrade rehearsal 020 → head | every stage PASS (old-server: owner) | — |
| backup → restore (isolated) | PASS, daily instance unchanged | — |
| packaged browser / public demo | 36/0 + probe; 259/0 + probe | 36/0 + probe; 259/0 + probe |

Not run by the lane: GitHub workflows, actionlint (refused by the session's permission checks; the review
ran it on identical files), the old-server stage (needs a Git build of 45be549; the review ran it: PASS).
The committed `R6-PYTHON-SUITES.json` was regenerated once more after the `EXTRACTOR_CONTRACT` guard test
(6/6 PASS, 805 ran); `suite_counts.py check --fresh-results` had reported exactly that staleness (release 142 → 143).
All results: lane tree or combined tree; rerun on merged main needed.
