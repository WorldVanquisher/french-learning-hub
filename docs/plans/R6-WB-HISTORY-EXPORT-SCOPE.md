# R6-WB-039: what the portable history exports — decision page

Status: **decision page; scope statement shipped; extension not implemented** (needs the owner's yes).
Lane workbooks, run R6-20261122, base 9f09c6f.

## What `learning_history_export_v1` holds today

Confirmed by the owner's real run (2026-11-22) and by `HistoryExportService.records()`
(`internal/application/history_export.go`): four record kinds only —

| Kind | Key | Texts (opt-in) |
| --- | --- | --- |
| `listening_material` | `listening:script:<pack id>` or `listening:video:<id>` | — |
| `speaking_take` | `speaking:prompt:<prompt>:take:<n>` | transcripts (`-transcripts`) |
| `writing_draft` | writing task + version | draft text (`-notes`) |
| `notebook_record` | `notebook:capture:<capture_id>` | learner's words (`-notes`) |

**Not exported:** everyday questions (learning entries that are not notebook records), their
analyses and feedback, extractions/units, Concepts (identity, membership, relations) and saved
vocabulary. This lane added the sentence to the export page (`portable.scope`, en + zh) and asks
release to carry it into ARCHITECTURE §4.8.1 (proposal `ARCHITECTURE.md.history-export.hunk.patch`).

## The question

Should the export also carry the four missing families? Each would be a new additive record kind
in `learning_history_export_v1` (old files still preview; import preview compares by key).

| Family | Proposed kind / key | Privacy | Size (order of magnitude) | Value |
| --- | --- | --- | --- | --- |
| Everyday questions | `entry`, `entry:capture:<id>` or `entry:<id>` | learner's own text: **opt-in** like notes | ~0.2–1 KB each; ~470 today → < 0.5 MB | high: the source of truth (Design Priority 1) |
| Analyses + feedback | `analysis`, per entry and version | AI text + human corrections; opt-in (texts) | ~1–3 KB each (bilingual) → ~1–1.5 MB | medium: re-creatable only by paid calls |
| Concepts | `concept` (identity, state) + current SAME members by unit key | identities are curated wording, not personal | ~0.3–1 KB each | medium: human annotation work |
| Saved vocabulary | `vocabulary_term`, `vocabulary:concept:<identity signature>` | low | tiny | low–medium |

Risks: a larger file with more personal text (keep every text opt-in, as now); unit/Concept keys must be
portable across databases (IDs are not — use capture IDs and identity signatures, never row IDs);
extraction and Concept history are append-only and large — export current state, not history.

## Options

- **A (recommended):** add `entry` (texts opt-in) and `vocabulary_term` first; then `analysis` (latest
  effective per entry, texts opt-in); `concept` last, after a portable key scheme is agreed.
- B: all four at once.
- C: keep the scope; only the statement (done).

Default if unanswered: **C** — nothing beyond the statement is implemented. Each step of A needs tests
in `history_export_r6_test.go` style (keys, omitted vs absent, preview same/new/conflict, privacy walk
R6-WB-024 extended to the new kinds).
