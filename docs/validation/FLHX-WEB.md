# FLHX-WEB: keyboard access to scroll areas, and the review queue's search text

Evidence is from vitest with jsdom. No browser was available: nothing here was
observed in a browser, and axe was not rerun. jsdom applies no layout or
cascade, so scrolling itself and the visible focus ring are checked only as
markup and stylesheet text. Results are from the lane tree; rerun on the merged
tree.

"Keyboard reachable" means the scrolling element is in the tab order, has an
accessible name, and shows the app's focus ring.

| Scrolling rule | How it is reached | Proof |
| --- | --- | --- |
| `.comparison-table-scroll` | itself: `ScrollRegion` named by the table caption | `ExperimentDashboard.test.tsx` |
| `.history-list` | itself: the list, named by the panel's title | `HistoryPanel.test.tsx` |
| `.week-table-scroll` | itself: `ScrollRegion` named by the table caption | `LearningWeek.test.tsx` |
| `.reading-layout .reading-passage` | itself: the Reading passage region; Mock Exam's passage article is reachable too, named by its title | `Reading.test.tsx`, `MockExam.test.tsx` |
| `.suggestions .suggest-queue` | itself, while it has units: in some states every checkbox is disabled and there is no link | `ConceptSuggestions.test.tsx` |
| `.record-evidence` (workspace) | itself: several states hold nothing focusable | `RecordDetail.test.tsx` |
| `.candidate-list.discovery-results` | content: every candidate card has an enabled button | `ReviewQueue.test.tsx` |
| `nav.ws-nav`, `.ws-sidebar` (workspace) | content: section buttons | `workspace.test.tsx` |
| `details.raw pre` | unused: no component renders it (FLHX-WEB-003, not reproducible) | `scrollRegions.test.ts` |

`web/src/scrollRegions.test.ts` holds this registry and fails on an unlisted or
stale scrolling selector in `styles.css`, `workspace.css`,
`workspace-tokens.css` and `theme-endfield.css`. It does not read the public
demo's or other stylesheets, or inline styles.

## Review queue search text (FLHX-WEB-006)

The search text is stored with the unit it belongs to, and a render for any
other unit shows that unit's seed. The tests record the screen at every React
commit (`Profiler`).

Not covered: the membership panel, selection and history still reset in an
effect, so the first commit for a new unit can carry the previous unit's values
for them.
