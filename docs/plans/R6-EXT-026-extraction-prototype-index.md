# R6-EXT-026: practice 2.x, the R4 loop and units — what is usable, what is PROTOTYPE

Owner: the extraction lane, R6-20261122. State on base `9f09c6fc`, checked in the code (not taken
from the records).

"Usable" here means reachable by the learner in the private workbench, or runnable by the owner with
one documented command. Everything below runs on synthetic or fixture data. None of it writes FLH's
database, and none of it calls a model.

| Piece | Label in its own doc | Where a person meets it | Contract | Evidence |
|---|---|---|---|---|
| **Practice prototype page** (2.1/2.2 feeds, grading, agent-return preview) | PROTOTYPE | **In the workbench**: Review Today mounts `PracticePrototype` (`web/src/pages/ReviewToday.tsx`). It reads the GENERATED, sealed modules `web/src/prototype/extractionPracticeFixture.ts` and `extraction22Fixture.ts`; state lives for the page only | `flh_practice_review_feed_v1` + `flh_practice_feed_additions_v1` (stable per SERVICE.md §7a) | `docs/validation/EXTRACTION-2-1.md`, `EXTRACTION-2-2.md`; `web/src/prototype/*.test.ts`; `tools/extraction/scripts/prototype_fixtures.py check` (R6-EXT-023) |
| Practice CLI (`practice`, `practice2`: draft → review → feed → packet) | PROTOTYPE | Owner, offline: `tools/extraction/PRACTICE.md` §1–§14 | `flh_practice_source_v1`/`v2`, packets v1–v3, `flh_agent_proposals_v1` | `docs/validation/EXTRACTION-2.md`, `-2-1.md`, `-2-2.md`; `tests/test_practice*.py` |
| Extraction service (`flh_extraction_service_v1`) | PROTOTYPE, private | Owner: a loopback container (`SERVICE.md`). **FLH does not call it** (decision page: R6-EXT-021) | stable routes, envelope and result codes; experimental review fields | `tools/extraction/SERVICE.md`; `docs/validation/EXTRACTION-3.md`; `tests/test_service.py`; sealed `fixtures/service_v1/01–09` |
| R4 learning loop and agent exchange (`flh_learning_loop_v1`, `flh_agent_context_v1`, `flh_agent_corrections_v1`) | PROTOTYPE | Owner, offline: `tools/extraction/LOOP.md`. Not served, not in the UI | experimental | `docs/validation/EXTRACTION-R4.md`; `tests/test_r4.py`; `scripts/r4_smoke.py --expect` |
| Units (`flh_learning_units_v1`, inbox, compare, rerun status, recall, vocabulary reference, handoff) | PROTOTYPE | Owner, offline: `tools/extraction/UNITS.md`. No UI consumer. A Go read-only parser exists (`internal/learningunits`, R6-EXT-022) with **no route** | experimental | `docs/validation/EXTRACTION-20261121.md`; `tests/test_xsubject.py`, `test_units_compare.py`; `scripts/xsubject.py --check` (31 parity checks per that record, reported-by-extraction 2026-11-21) |
| Unit quality evaluation (`unit_eval`) | PROTOTYPE | Owner, offline | `flh_units_eval_v1` | `EXTRACTION-20261121.md` §3: authored coverage 8/13, the same author wrote gold and proposals, so it is an upper bound |
| **FLH's real knowledge extraction** (for contrast) | production | **In the workbench**: Request extraction → `POST /entries/{id}/extractions`, provider `anthropic` or `openai` (R6-EXT-005) | `knowledge_extraction_v2` | `docs/ARCHITECTURE.md` §5; `internal/extractor` tests |

## Gaps that keep the prototypes prototypes

- No learner study and no independent gold set (EXTRACTION-20261121 §7, EXT-099 target: 20
  documents, 4 subjects).
- No consumer for units or the loop, and the practice page reads fixtures, not the learner's data.
  R6-EXT-021 recommends keeping it so until the owner asks for practice on their own questions.
- The French in fixtures is A1/A2 and needs a native-speaker check before learner use (header of
  `extractionPracticeFixture.ts`).
