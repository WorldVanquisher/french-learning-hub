# Recall Practice v1

Contract for session-only recall practice from Concept detail.
Moved unchanged from `AGENTS.md` (lines 605–614 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Recall Practice v1 (workbench, Knowledge Library)

- `web/src/pages/RecallPractice.tsx` is a private, session-only practice started
  from Concept detail. It uses only `GET /knowledge-library/concepts/{id}` and
  `GET /knowledge-library/units/{id}/source`; candidates are backend
  `supporting_units`, re-checked via the source read. The learner selects (none
  preselected, at most 5 of the first 10).
- Questions are shown without title, statements, examples or context; the
  reveal is the stored unit statement (Explanation-language preference) labelled
  as a reference, not a grading rubric. No answer judging, score, schedule or
  persistence: attempts and self-checks stay in component state, never in
  requests, logs or browser storage. Never offered in the public demo.

## Recall practice across Concepts

- `web/src/pages/RecallPracticeMulti.tsx` is the same private, session-only
  practice started from two to five Concepts ticked in the Knowledge Library's
  keyword results (`MULTI_MAX_CONCEPTS` = 5; retired Concepts have no tick box;
  nothing is ticked by default). It uses only the two GETs above: no route, no
  migration, no storage, no provider. Never offered in the public demo.
- Candidates: each chosen Concept's first `MULTI_CANDIDATES` (5) `supporting_units`,
  re-checked through the unit's source read exactly as in v1. A unit that two
  chosen Concepts list is offered once (the first Concept it is a ready
  candidate for, in selection order). The learner chooses at most 5 questions in
  all (`PRACTICE_MAX`); none preselected.
- Order: `interleave` takes one card per Concept in turn (Concepts in selection
  order, cards in Library order). No randomness: one choice, one order.
- Before the reveal no Concept title, statement, example or context is shown
  (setup labels groups "Concept #id" only). After the reveal the card names its
  Concept ("From Concept #id: title"). A Concept that is retired, missing or
  unreadable, and any unit that cannot be offered, are listed under "Not
  offered" and do not stop the other cards.
- Attempts and self-checks stay in component state: no write request, no
  browser storage, no log. Tests: `RecallPracticeMulti.test.tsx`.
