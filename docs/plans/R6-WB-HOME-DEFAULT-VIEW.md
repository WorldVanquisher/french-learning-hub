# R6-WB-017: Home as the default workbench view — decision page

Status: **prototype only, not applied** (owner has not decided). Lane workbooks, run R6-20261122.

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
