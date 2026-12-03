# R6-EXT-036: FLH-154 findings F1–F6 and decisions D1–D7, status on base 9f09c6fc (2026-11-22)

Owner: the extraction lane, R6-20261122. Checked in the code and files on base. Nothing here was
decided by the lane.

Sources:
- `docs/validation/FLH-154-extraction-eval-review.md` (F1–F6);
- `FLH-154-decision-memo.md` (D1–D7);
- `FLH-154-part3-memo.md`, `FLH-154-part4-memo.md` (re-pin, part-4 D1–D3).

**Paid runs: still NO-GO**, as part 4 left them, and AWS is deferred (owner 2026-11-22).

## Findings

| # | Finding (short) | Status on base | Evidence | Next step |
|---|---|---|---|---|
| F1 | Unit F1 ignores non-scorable rows; `quality` 1.0 vs `evaluate` 0.927 (G5) | **Open.** The fix is P1 in `repin-proposal.patch`, not applied. `tests/test_reporting.py` still has its `@expectedFailure` (the suite's 1 known xfail) | re-verified by R6-EXT-025: with the patch, that test becomes an unexpected success | Apply with the re-pin (owner) |
| F2 | `{}`, `null`, `{"units": null}` count as `valid_empty` | **Open** in the scorer (P2, not applied). Separately, R6-EXT-006 made the **production validator** refuse a missing `units` key (`{}`) and a null `units` as `invalid_output`, so the Go path no longer accepts two of the three | `internal/extractor/decode.go`; `cmd/extraction-render/smoke_test.go` | Re-pin (P2), and re-score with the new validator |
| F3 | ≥ 100 judged examples can cover only ~25 objectives | **Open.** The reviewer sample covers 25 of 45 objectives; `REVIEW_SHEET_V1.csv` has 37 rows and **0 filled verdicts** | `tools/extraction/review/` | Owner fills the sheet; extend the sample to all 45 objectives (D3) |
| F4 | Abstention on all false-premise cases stays eligible | **Partly**: `quality` counts by `case_type`, and `decision.gates` has no case-type limit | `flh_extraction/quality.py:135`, `decision.py` | Owner decision D4 (a pre-registered limit) |
| F5 | `compare` never re-checks the validator sources; `decision.py` unpinned | **Open.** The fix is P3 in the re-pin patch. **New (R6-EXT-025):** the validator moved into `decode.go`, `normalize.go` and `internal/llm`, which `VALIDATOR_SOURCES` does not list. Fix: `proposals/R6-EXT-025b-validator-sources-with-repin.patch` | `matrix.py:30`; the readiness matrix pins `internal/extractor/openai.go` at base `60eeceb0…` | Apply 025b together with the re-pin |
| F6 | Exact 0.05 lead depends on floating point | **Open**: `decision.py:179` compares the unrounded difference | `flh_extraction/decision.py` | Small fix: `round(best - second, 3)` plus an exact-margin test. It changes `decision.py`, so do it with the re-pin |

## Decisions (decision memo D1–D7, part 4 D1–D3)

| # | Decision | Status | Recommendation |
|---|---|---|---|
| D1 | Unit F1 counts non-scorable rows (F1/G5), then re-pin | Not decided; patch ready | Yes. The re-pin now also changes the service `deployment_id` (R6-EXT-025), so release must re-pin it too |
| D2 | `null` / `{}` / `{"units": null}` non-scorable (F2) | Not decided; patch ready | Yes |
| D3 | Human F1 per objective; extend the sample to 45 | Not decided; sheet empty | Yes |
| D4 | Abstention limit on false-premise cases | Not decided | At least report by case type; a limit of ≤ 1 of 8 is the memo's example |
| D5 | Use the human false-claim rate (G6) | Not decided. Part 3 offers the experimental report as a draft; part 4 D1(a) is the procedural rule | Part 4's (a): act on a winner only when `experimental-report` agrees |
| D6 | Keep the safety fixes G1–G4 | **Done on base** (they are in the code: duplicate refusal, PENDING on incomplete runs) | — |
| D7 | Spend ≤ $10.56 GPU and 472 provider requests | **owner-only: AWS 延后（owner 2026-11-22）** for the GPU part. The 472 provider requests are not AWS: R6-EXT-031 estimates them at $0.09–$20 depending on the model, and R6-EXT-032's `budget-run` caps them | After D1–D5 and the sheet |
| P4-D1 | Decision report proposes the false-claim system (G6) | Not decided | (a) a procedural rule, written into the runbook |
| P4-D2 | Scope of per-unit reviewer evidence | Not decided | The review sample's ids |
| P4-D3 | One explicit `no` excludes a system | Not decided | Keep |

**Smallest next step for the owner:**
1. Fill `REVIEW_SHEET_V1.csv` (35 items, 8 disputed).
2. Decide D1–D5.
3. Apply the re-pin together with 025b and the F6 rounding, in one change.
4. Release re-pins the extraction service `deployment_id`.

Only after that does any paid step (GPU, AWS-deferred, or the 472 provider requests) make sense.
