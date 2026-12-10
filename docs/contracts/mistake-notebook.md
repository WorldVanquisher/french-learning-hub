# Mistake Notebook v1 and sections

Contract for capture `source_ref`, retry marks, Grammar/Vocabulary views, Home sections.
Moved unchanged from `AGENTS.md` (lines 757–778 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Mistake Notebook v1 (private workbench)

- Optional `source_ref` on `learning_capture_v1` (`listening_item`,
  `reading_item`, `writing_correction`, `speaking_improvement` + record id +
  1-based item; `attempt` only for listening/reading when the learner ticks
  it). Validated against stored items by `MistakeSourceResolver` (422
  otherwise) and stored in `learning_capture_sources` (migration 019) in the
  capture's transaction. The fingerprint includes it only when present.
- `UNIQUE(type, record_id, item)`: a second record for the same item is
  `409 source_already_saved` with the existing `entry_id`. Never link old
  records by parsing prose or capture IDs; never backfill or rewrite them.
- `mistake_retry_marks` is append-only and learner-explicit; a mark is not a
  Concept judgment, score or schedule. Retry sessions keep answers and
  self-checks in the page only.
- After **Reveal** (never before), a typed answer is compared word by word
  with the reference, in the page, using the dictation comparison
  (`web/src/pages/retryDiff.ts`). The differences are hints ("May be…"), with
  no count, percentage or score, and are headed by who wrote the reference:
  only an `authored` one is a reference answer, anything else a suggestion.
  At the end, **Practise only … not yet right** repeats just the cards
  self-checked **Not yet**, in order and with empty answers, without a request
  or browser storage.
- Grammar/Vocabulary views (`concept_kind_view_v1`) classify active Concepts
  only by the kinds of current supporting units (all grammar / all
  vocabulary); everything else stays unclassified. Reuse the Knowledge
  Library search and Concept IDs; no second catalog. Contract:
  `docs/ARCHITECTURE.md` §4.8, A.20. Never in the public demo.
- Sections v1: the **Home** tab (`LearningHome.tsx`) only opens the seven
  sections. Items label the reference `authored` or `generated` (from stored
  provenance) and keep the learner's side apart; items stay on their source
  version (`latest_version` flags a newer one); an unresolvable source degrades
  that item only (`source_status`), never the list, and is never guessed.
