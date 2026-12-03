# R6-EXT-017: Speaking model decisions, status on base 9f09c6fc (2026-11-22)

Owner of this note: the extraction lane, R6-20261122. Sources:
- `docs/validation/SPEAKING-MODEL-V1.md` §12 (D1–D7);
- `docs/validation/SPEAKING-LOCAL-PROVIDER.md` §8 (D-S1…D-T1, which refine D1–D6);
- the code on base.

"Decided" means the code or a merged document carries it. Nothing here was decided by this lane.

## D1–D7 (SPEAKING-MODEL-V1)

| # | Question | Status | Evidence on base | Recommendation |
|---|---|---|---|---|
| D1 | Use the local service for Speaking transcription, and which model | **Open**: the code supports it, nothing turns it on. Daily use cannot turn it on until the compose and wrapper forwarding lands (D-S2) | `SPEAKING_TRANSCRIPTION_PROVIDER=local` exists (`internal/config/speaking.go`, `internal/speaking/transcribe.go` `NewLocalTranscriber`); default `disabled` | whisper-small (`…/d20b5c67adbff447`) when 2 GB can be reserved, else whisper-base. Opt in after D-S2 |
| D2 | Apply the Go local-provider patch | **Decided: applied** (FLH #159) | AGENTS.md "Speaking v1" local bullet; `local:<deployment_id>:speaking_transcription_v1` provenance; tests `internal/speaking/local_test.go`, `internal/transport/http/speaking_local_integration_test.go` | — |
| D3 | `not_french` as a warning only | **Superseded, open as D-L1.** SPEAKING-LOCAL-PROVIDER §4 measured warning-only and advises against it (it turns English or Mandarin into French text) | `tools/speaking/flh_speaking/model.py` `NOT_FRENCH_FR_MAX = 0.2` (unchanged) | Do not make it warning-only. Decide D-L1 instead |
| D4 | Promote the pilot checkpoint | **Decided by the data: keep the baseline.** Both the v1 pilot and the punctuated smoke are KEEP_BASELINE | SPEAKING-MODEL-V1 §8; SPEAKING-LOCAL-PROVIDER items 13–15 | No action; serve pretrained |
| D5 | Consented learner (L2) evaluation data | **Open.** Nothing collected; no consent or retention flow exists | no table, no route | (b): a small, consented set, about 30 speakers × 10 takes, with explicit per-take opt-in, a retention limit and deletion |
| D6 | AWS budget for the next experiment | **owner-only: AWS 延后（owner 2026-11-22）** | `tools/speaking/aws/` holds the owner's commands only | Only together with D5 or punctuated targets (= D-T1) |
| D7 | Adopt `SPEAKING-MODEL-V1/agents-md-proposal.md` into AGENTS.md | **Partly**: the short local-provider bullet is in AGENTS.md; the proposed "Local Speaking transcription (tools/speaking, optional)" section is not | AGENTS.md "Speaking v1" section | Adopt after D1, through the AGENTS.md split (R6-EXT-044 lists it as a `docs/contracts/` candidate) |

## Later decisions (SPEAKING-LOCAL-PROVIDER §8)

| # | Question | Status | Recommendation |
|---|---|---|---|
| D-S1 | Turn on local transcription for daily use | Open (= D1) | Yes, whisper-small |
| D-S2 | Forward `SPEAKING_TRANSCRIPTION_BASE_URL`/`_TIMEOUT` in Compose and the daily wrapper | **In progress, R6**. The release lane applied the 011 patch on its tree (R6-REL-032, reported-by-release). That tree also needs `R6-EXT-011b` for its forwarding guard test (`NOTES-FOR-release.md` §0). Not merged | Apply 011 + 011b; reach the service through a private host address or an internal Compose network, never a public port |
| D-S3 | UI wording for a local, unbilled transcriber (`workbooks-ui-request.md`) | **Open**: `web/src/i18n/en.ts` has no local wording. The failure reasons are proposed in R6-EXT-016 (`proposals/R6-EXT-016-speaking-local-failure-wording.patch`); the "may be billed" strings are not changed | Apply 016 and finish the billing strings in the Workbooks lane |
| D-L1 | Language rule P(fr) < 0.01 as `flh_speaking_transcribe_v2` | Open (code at 0.2) | Yes, after re-running the v1 evaluations under the new deployment identity |
| D-N1 | Store and show `flh.warnings` | Open, optional | Later; needs a migration (the owner's number) |
| D-T1 | AWS budget for the 180-step punctuated job | **owner-only: AWS 延后（owner 2026-11-22）** | Only if accuracy beyond pretrained small is wanted |
