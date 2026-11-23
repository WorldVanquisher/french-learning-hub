# R6-WB-044: workbooks contract blocks in AGENTS.md that can move to docs/contracts/

Status: **list only; AGENTS.md not edited** (shared document; release integrates, owner decides).
Lane workbooks, run R6-20261122, base 9f09c6f. Line numbers are the base's `AGENTS.md` (1,074 lines).
Context: design note §5 P1-7 ("AGENTS.md ≤ 250 lines of rules; feature contracts in
`docs/contracts/<feature>.md`; each lane edits its own contract file").

## Blocks this lane owns or co-owns (feature contracts, not agent rules)

| AGENTS.md block | Lines | Length | Proposed file | Stays in AGENTS.md |
| --- | --- | --- | --- | --- |
| Review Today (incl. Make practice, learning week, practice prototype, practice checks, history export) | 687–723 | 37 | `docs/contracts/review-today.md` + `docs/contracts/history-export.md` | one line each: name, contract path, "never in the public demo" |
| Mistake Notebook v1 (incl. Sections v1, Grammar/Vocabulary views) | 724–748 | 25 | `docs/contracts/mistake-notebook.md` | one line |
| Authored listening scripts (workbook) | 792–831 | 40 | `docs/contracts/listening-scripts.md` | one line + "never fabricate a link, video ID or timestamp" (a safety rule, keep) |
| Recall Practice v1 | 572–584 | 13 | `docs/contracts/recall-practice.md` | one line |
| Exam Reading v1 | 604–621 | 18 | `docs/contracts/reading.md` | one line |
| Exam Writing v1 | 622–640 | 19 | `docs/contracts/writing.md` | one line |
| Mock Exam v1 | 749–764 | 16 | `docs/contracts/mock-exam.md` | one line |
| Saved vocabulary (VOC) — **not in AGENTS.md today** | — | — | `docs/contracts/vocabulary.md` (from `docs/plans/VOC-VOCABULARY.md` §§2–5) | one line |
| Migration gate (R6-WB-003) — new | — | — | `docs/contracts/migration-gate.md` (from `docs/plans/R6-WB-MIGRATION-GATE.md`) | one line + "a populated database is never migrated silently" |

Together ≈ 168 lines of the 1,074 (≈ 16%). Other lanes' blocks (Listening v1 585–603 and Daily
Listening 765–791 are shared with extraction/listening; Speaking v1 641–686 is extraction/speaking;
M10–M13, FLH-0xx are older milestone contracts) are for their owners to list.

## What must stay in AGENTS.md (rules, not contracts)

- "Never in the public demo" for each private feature (one line per feature, or one sentence listing them).
- Safety lines: never store audio; never fabricate links/timestamps; never download YouTube media or run ASR
  outside the documented local service; no automatic retry; providers default `disabled`.
- Pointers: "Feature contracts live in `docs/contracts/`; a lane edits only its own contract file; the
  owner or release merges AGENTS.md."

## Procedure (for whoever does the move)

1. Copy each block verbatim into its contract file (title, "Status: implemented", owner lane, then the
   bullets), so nothing is reworded in the move.
2. Replace the block in AGENTS.md by its one-line pointer; keep the safety lines above.
3. `grep -rn` the old block's distinctive phrases (e.g. `practice_draft_v1`, `review_today_v1`,
   `source_already_saved`) to make sure each now lives in exactly one contract file.
4. One commit, docs only; reviewers diff the moved text (`diff <(sed -n 687,723p AGENTS.md) docs/contracts/review-today.md`).
