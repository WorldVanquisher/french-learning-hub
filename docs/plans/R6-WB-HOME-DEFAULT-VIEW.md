# R6-WB-017: Home as the default workbench view — decision page

Status: **applied by recommendation (option A), 按推荐，待 owner 确认** — lane wbnext, run R6-20261122-w7
(WBN-002/003; OWNER-DECISIONS-v1.2 row 9, W2). Originally: prototype only, lane workbooks, run R6-20261122.

## Today

`web/src/sectionAddress.ts:20` sets `DEFAULT_VIEW = "review"`: opening the workbench at `/` (empty
fragment) or an unknown fragment shows **Concept Review**, a curation tool. The learner-facing
sections start from **Home** (`#/home`, `LearningHome.tsx`), which only opens the seven sections.
Every other section keeps its own address (`#/<view>`), so bookmarks are unaffected either way.

## Options

| Option | Change | Pros | Cons |
| --- | --- | --- | --- |
| **A (recommended)** Home by default | `DEFAULT_VIEW = "home"` (one line) + tests that assume Review on load set `#/review` first | daily learner lands on the learning sections; Concept Review stays one click (and one address) away | ~15 tests to adjust; anyone who relies on `/` opening Review must bookmark `#/review` |
| B keep Review | none | no change | first screen is a curation queue for a learner who came to practise |
| C remember the last section | browser storage | returns where you were | AGENTS.md sections note "Nothing is written to browser storage" for addresses; storage can fail; hides a predictable start |

Recommendation: **A**. Default if unanswered: **B** (no change; this lane applied nothing).

## Prototype evidence (real run, NAS, Node 22.23.5, scratch copy of `web/`)

`proposals/R6-WB-017-home-default-view.prototype.patch` (the one-line change). Full vitest with it,
compared with the same copy unchanged (the copy has its own artifacts: tests that read files outside
`web/` fail in both runs and are not counted):

- fails only with Home as default: `App.test.tsx` 7 (Concept Review tests render `<App/>` and expect
  Review on load), `SectionAddress.test.tsx` 3 (empty address = default section), `workspace.test.tsx` 2
  (skip control and navigation pressed state), `i18n.test.tsx` 2 (they read a Review string after load),
  `DailyJourney.test.tsx` 1; `Reading.test.tsx` 1 and `EvidenceDiscovery.test.tsx` 1 also failed in that
  run (not checked whether they depend on the default).
- Implementing A therefore means: change the constant, then in each of those tests start at `#/review`
  (or assert Home where the test is about the default). No backend, route or storage change.

## Not affected

Public demo (its own app, no workbench views); server routes (the fragment never reaches the server);
`#/review` and every other section address.

## Applied (R6-20261122-w7, lane wbnext, WBN-002/003) — 按推荐，待 owner 确认

| | |
| --- | --- |
| Question | Which section opens for `/` (empty fragment) and for an unknown fragment? |
| Options | A Home / B keep Concept Review / C remember the last section |
| Trade-offs | see "Options" above; A changes no route, server code, storage or address format |
| Recommendation | A (OWNER-DECISIONS-v1.2 row 9) |
| Default taken | **A**, applied: `web/src/sectionAddress.ts` `DEFAULT_VIEW = "home"` (the prototype's one line, unchanged on the v1.2.0 candidate tree) |
| Undo | set `DEFAULT_VIEW` back to `"review"` and revert the test edits listed below |

What did not change: `#/<view>` deep links (including `#/review`), Back/Forward (one history entry per
section chosen, none of their own), the empty address staying empty on the default section, an unknown
fragment corrected in place (now to `#/home`), the workspace focus rescue and the skip control, nothing in
browser storage, the public demo (its own app; its build JS is 371,646 B, the same as the v1.2.0 candidate).

One visible difference: opening `/` now shows Home, whose "Continue where you left off" reads four lists
(GET only: listening materials, reading lessons, writing tasks, speaking exercises) instead of the Concept
Review queue. No write, no provider call.

Tests (vitest, real run, NAS, Node 22.23.5): 875 → 878, all pass. New in `SectionAddress.test.tsx`: Home for an
empty address without a Concept Review read; `#/review` deep link + Back from Home with focus on the title; a
Home card replacing the default section hands focus to the opened section's title and Back returns to the empty
address. Adjusted (start at `#/review` or expect Home): `App.test.tsx` (inspector test + Concept Review position
block), `SectionAddress.test.tsx` (3), `workspace.test.tsx` (2), `DailyJourney.test.tsx` (1), `i18n/i18n.test.tsx`
(2, one line each), `pages/Reading.test.tsx` (1: its "no exercise call" check now names reading's own path,
because Home's Continue list reads `GET /api/speaking/exercises`).

Documents that still say Concept Review is the default (not this lane's files; proposals in the wbnext handoff):
`docs/ARCHITECTURE.md` (§ Sections v1, § Addresses), `docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md` §11.1.
