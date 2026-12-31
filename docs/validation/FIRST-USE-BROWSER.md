# First use on an empty database, in a real browser

Four walks are recorded here. All used `scripts/validation/first_use/walk.mjs` on a new, empty database.

1. **2026-12-30, round FLHR22, lane `flh-firstuse`.** Base v1.4.1 (`d26e037`), none of the first-wave lanes merged.
2. **2026-12-31, round FLHR26, lane `flh-firstuse2`.** Base `686f311`, with the first-wave work merged: the starter
   course on Home, saving a selected word (migration 026), content error reports (025), one-click save of a missed
   Reading question, click-a-word lookup. The walk follows acceptance item A1.
3. **2026-12-31, round FLHR30, lane `flh-phonebars`.** Base `317e893`. One phone layout for the save bar and the
   lookup panel, walked with a synthetic dictionary file (see "Walk 3" below).
4. **2026-12-31, round FLHR31, lane `flh-golivefix`.** Base `dcc9ea2`. Saved words kept current across the pages
   that stay mounted, and the Listening marks kept after Reading (see "Walk 4" below).

## Browser and instance (all walks)

- Browser: Chrome for Testing headless shell, `--version`: Google Chrome for Testing 159.0.8154.6, driven by
  `playwright-core` 1.49.1 on Node 22.23.5. No Safari, no Firefox, no real phone.
- Instance: `go build ./cmd/server` of the tree, a new empty SQLite file per run, `LISTEN_HOST=127.0.0.1`, a free
  port above 18600, `READING_PROVIDER`, `WRITING_PROVIDER` and `LISTENING_PROVIDER` set to `disabled`, the
  workbench built with `vite build` and served by the server (`-web-dir`). Every request to a host other than the
  instance is blocked and counted: 0 in the runs reported here. No dictionary file was configured, except for the dictionary
  runs named below (a run of walk 2, see its "known remaining limit", and walk 3, `WITH_DICTIONARY=1`). The daily
  instance, its data and its Docker container were not touched.

## How it was run

    BASE=http://127.0.0.1:<port>/ DB=<dir>/app.db CHROMIUM=<browser> PW=<dir with playwright-core> OUT=<dir> SIZE=desktop|phone node walk.mjs

`SIZE=desktop` is 1280×800. `SIZE=phone` is a 375×812 viewport with touch emulation (`isMobile`, `hasTouch`,
device scale factor 2). The script records, per step, what is on the screen, whether the control for the next step
was visible without scrolling, the script seconds (including a 600 ms settle: a lower bound for a person), whether
the page scrolls sideways, and a screenshot. A missing control is `blocked`, not an error, so the script can be re-run
unchanged; exit code 1 means some step was blocked or failed.

**Selecting a word.** On the desktop run a real mouse double-click selects the word. On the phone run the script
sends a one-second touch press through the DevTools protocol; in this headless browser that does **not** select a
word, so the script then sets the selection on the word's own range and the page reacts to the real `selectionchange`.
The step note says which method was used. A finger long-press, the native selection handles and the touch keyboard
were not exercised.

**"The next day".** The server reads the real clock and cannot be given another one. Between the sessions
`scripts/validation/first_use/shift_days.py` moves every stored RFC 3339 timestamp of the throwaway database one day
back (110 values in the FLHR26 runs), and the last steps open Review Today in a new browser context. That checks
listing from stored dates. It does not check the server's clock, a real overnight, a time zone change, or any
scheduling that depends on a clock the server holds in memory.

## Walk 2 (FLHR26): steps and result

Final runs, one per size, each on a database empty at the start. 20 steps per size; the last one
("the saved word is in Review Today") is blocked at both sizes, the other 19 are ok.

| # | Step | Desktop 1280×800 | Phone 375×812 |
| --- | --- | --- | --- |
| 1 | Open the app on an empty database | ok | ok |
| 2 | Home: add the starter course | ok | ok |
| 3 | Home: Start day 1 (opens the reading) | ok | ok |
| 4 | Click one word: the lookup panel answers "No dictionary file is set up yet…", no selection starts | ok | ok (tap) |
| 5 | Select a word: the save bar shows "Selected: …" and a Save word button that nothing covers | ok (double-click) | ok (selection set by script) |
| 6 | Press Save word: "Saved “…” to My vocabulary." | ok | ok |
| 7 | The saved word is marked in the text (CSS Custom Highlight registered) | ok | ok |
| 8 | Undo: "Removed …", the mark is gone | ok | ok |
| 9 | Select and save the word again | ok | ok (selection set by script) |
| 10 | Answer question 1, reveal | ok | ok |
| 11 | "I missed it": a "Save to Mistake Notebook" button appears | ok | ok |
| 12 | Save to Mistake Notebook (one click): "Saved … as learning record #1" | ok | ok |
| 13 | Open Mistake Notebook | ok | ok |
| 14 | Mark the saved miss for retry | ok | ok |
| 15 | Home → Open Vocabulary: the word is listed under "Saved from texts (1)" | ok | ok |
| 16 | Cloze round: answer the blank with the saved word, Check says "Same as the original sentence." | ok | ok |
| 17 | Home → Listening of day 1 opens | ok | ok |
| 18 | Listening: Reveal, Show the full transcript, select a word, Save word | ok (double-click) | ok (selection set by script) |
| 19 | Next day: Review Today lists the marked miss ("You marked this for retry on …") | ok | ok |
| 20 | Next day: the saved word is on Review Today | **blocked** | **blocked** |

Counts from the final runs (no dictionary file): no horizontal scroll on any step, no console error, no foreign request, at both sizes.
Script time summed over the 20 steps: 17.6 s desktop, 21.6 s phone (automation time, not a person's time).

Step 20 is blocked because Review Today lists Speaking steps and notebook records marked for retry
(`internal/application/review_today.go`); a saved word is neither. Review Today's order and rules were not changed.
The decision is recorded for the owner in the lane handoff.

## Findings and fixes (walk 2)

Found by the walk, fixed with a failing test first, each test shown red before the change:

1. **Save word button below the fold.** The save bar is sticky inside the text's box. Where the text starts near
   the bottom of the screen, the button measured at y=810 of 800 (desktop) and y=811 of 812 (phone). A new selection
   now brings the bar into view with `scrollIntoView({ block: "nearest" })`.
   `web/src/pages/reading/SavePhraseScope.tsx`, test in `SavePhraseScope.test.tsx` (red before, red again with the
   call removed).
2. **The dictionary panel covered the Save word button on a phone.** Both are sticky to the bottom edge, the panel
   comes later in the page and was painted on top. *Superseded in walk 3:* the layout chosen then (panel above the
   bar) did not hold at the end of a page; see "Walk 3".

3. **Blank page on "Reveal answers and evidence" in every starter-course listening lesson.** Authored scripts were
   stored with `"annotations":null`, and the Listening page reads `.length` of it. The API now always sends an
   array (`internal/storage/sqlite/listening_repository.go`, `scanExercise`), which also repairs databases written
   before the fix. Test `TestStarterListeningContentAnnotationsIsAnArray` in
   `internal/transport/http/starter_course_integration_test.go` (red before the change).
4. **"You have not saved any term yet. Save one from the approved vocabulary below." above a list that held the
   saved word.** The text now says that a word saved from a Reading or Listening text is listed under "Saved from
   texts" (English and Simplified Chinese; `vocabulary.emptyBook`; `Vocabulary.test.tsx` updated, red before).

5. **Idle overlays lay over the first lines of the text.** On the phone's first screen the passage starts at the
   fold; the always-present save bar (and, with a dictionary file, the lookup panel) was clamped onto the first
   line, so a tap on the first word hit the bar (`elementFromPoint` returned `DIV.save-phrase-bar`) and looked
   nothing up. Both are now `position: static` while idle (class `idle`) and sticky only once there is a selection or
   an answer; an answer wholly below the screen is scrolled in (not one already visible: moving the page broke the
   second click of a double-click). This part is kept in walk 3.

The "known remaining limit" of walk 2 (a double-click on a transcript line at the bottom of the screen, dictionary
file on, did not select the word) is fixed in walk 3.

Not fixed, recorded in the lane handoff for their owners: Review Today has no source for saved words; Home →
Open Vocabulary lands on a page titled "Mistake Notebook"; on the phone the first screen of that page is the empty
"My vocabulary" card, and the "Saved from texts" card with the word is below it.

## Walk 3 (FLHR30): one phone layout for the save bar and the lookup panel

Two lanes had fixed the same phone problem in opposite ways (panel at the bottom with the bar above it; bar at the
bottom with the panel above it). Walk 3 chose one and walked it with a dictionary file.

**Dictionary file.** `FLH_DICTIONARY_FILE` pointed at a synthetic `dictionary_v1` file of 85 entries (every word of
three or more letters in the day-1 Reading and Listening texts, each meaning `synthetic meaning of <word>`), kept
outside the repository. The walk enables two more steps with `WITH_DICTIONARY=1`:

- *step 19*: in the revealed Listening transcript, scroll so the **last word of the last line** is 24 px above the
  bottom edge, then desktop: a real double-click; phone: a tap (the answer opens), then the long-press method of
  walk 2 (script-set selection here, see above). Expected: the word is the selection, Save word is on the screen and
  not covered, Save works. The page is reopened first, so no "Saved … Undo" bar from an earlier step is up.
- *step 20*: tap a word (its meaning must be on the screen), then select another word: the meaning and the Save word
  button must both be inside the screen and must not overlap; Save works.

**Result** (final build; one run per size and mode; 0 foreign requests, 0 console errors, no horizontal scroll in any
step; automation seconds, not a person's):

| Run | Steps | ok | Blocked |
|---|---|---|---|
| desktop 1280×800, dictionary | 22 | 21 | step 22 (saved word not on Review Today, unchanged) |
| phone 375×812, dictionary | 22 | 21 | step 22 (same) |
| desktop, no dictionary | 20 | 19 | step 20 (same) |
| phone, no dictionary | 20 | 19 | step 20 (same) |

Desktop step 19 was also run three times in a row on the final build: ok each time. In step 20 the desktop button
was at y=567 and the answer at y=619–800 (of 800); on the phone y=476 and y=528–812 (of 812).

**What the real browser found that the jsdom tests could not** (each now has a test; the first two were found
by the walk before the final layout):

1. *The "panel above the bar" layout fails at the end of a page.* The bar is sticky only inside its own box, which
   ends before the panel; the panel's `bottom: var(--save-bar-height)` then lifts it over the bar, which sits at its
   natural place (screenshot `desktop-20` of the first dictionary run: the Save word row drawn through the answer).
   Chosen layout: the page order text → save bar → answer panel is kept, the panel sticks at the edge, the bar sticks
   just above it (`--word-lookup-h`, published by the panel, `0px` while the panel is idle).
2. *Text at the fold, answer open, then a selection:* both sticky boxes are clamped to the top of the lookup box, which is
   about 60 px above the fold, so the 276 px answer lay over the Save word button (found with a probe on the phone;
   walk step 5 reported "covered by P.hint"). `components/stickyRoom.ts` scrolls the page by what the two lack (plus
   16 px) when both are showing; after it the probe measured bar 475–536 and answer 536–812 of 812.
3. *The second click of a double-click came before the effect that marked the panel "settling".* The class is now set in
   the same update that shows the panel. With `pointer-events: auto` instead of `none` the walk's step 19 is blocked
   again in the real browser (selection spread into the answer text).

**Reverting experiments in the real browser:** settling disabled → desktop step 19 blocked; `stickyRoom` disabled →
phone step 5 blocked ("covered by P.hint").

**Known limits.** Once a word is saved, the bar stays at the bottom edge ("Saved … Undo") until the next selection or
Cancel, and covers the bottom strip of the text; the learner scrolls the text up a little (step 19 therefore reopens
the lesson first). Phone selection is still script-set (see above): no real long-press, handles or touch keyboard.
Only the one Chrome for Testing build was used; nothing was run in Safari or Firefox. Review Today still has no
source for saved words (owner decision, unchanged).

## Walk 4 (FLHR31): saved words across kept pages

Four steps were added after step 18 (the word saved in Listening). Vocabulary, Reading and Listening stay mounted
while hidden, and every move below is a hash change in the same page, never a reload:

| # | Step | desktop | phone |
|---|---|---|---|
| 19 | Back to the Vocabulary opened at step 15: "Saved from texts (N)" equals the server's count (`GET /api/saved-phrases`) | ok (2 = 2) | ok (2 = 2) |
| 20 | Reading: save another word, back to Vocabulary: the word is listed and the count equals the server's | ok (3 = 3) | ok (3 = 3) |
| 21 | Vocabulary: remove that word; back in Reading the same word offers Save word (not "already saved") and saves | ok | ok |
| 22 | Listening after Reading: the page-wide `saved-phrase` highlight holds a range inside the Listening transcript | ok (1 in Listening, 3 in Reading) | ok (1, 3) |

Steps 1–18 and 23 were ok at both sizes; step 24 (the saved word on Review Today) stays **blocked**, as in walks 2
and 3: Review Today has no saved-word source (an owner decision). 0 requests to another host and 0 console errors
in each run. On the phone size the selection was set by script (the long press did not select in this headless
browser), as in the earlier walks.

The same script was also run, at the desktop size only, against a build of the base `dcc9ea2` (server and
workbench), on its own new empty database. Steps 19–22 were **blocked** there: step 19 "Vocabulary shows Saved from
texts (1), the server has 2"; step 20 "Vocabulary shows 1 (server 3)"; step 21 no Remove button for the word (the
stale list never showed it); step 22 "no mark in the Listening transcript (3 elsewhere)".

The walk itself needed two corrections, both in the new steps: the cloze round practised at step 16 is still open
when Vocabulary is shown again (the page keeps its state), so the step ends it first; and the "Saved …" line of the
hidden Listening page also matches a text search, so the new steps look only at visible elements. The next-day step
now waits until Review Today has finished loading before it reads the list.

## Walk 1 (FLHR22, base v1.4.1): result

The loop the base could offer (read an authored passage, miss a question, keep the miss, mark it for retry,
practise it, open Review Today the next day) completed at 1280×800 and 390×844. The loop of acceptance item A1
(keep a word, practise it, see it in Review Today) did not: there was no control to keep a word (three steps blocked
at both sizes). One empty-state fix was made then: the empty Grammar / Vocabulary / Unclassified views explain where
a Concept comes from (`web/src/pages/ConceptKinds.tsx`, test `ConceptKindsEmpty.test.tsx`).

## Not walked

Reading and Listening with a provider on; Writing, Speaking and Mock Exam beyond their first screen; the sign-in
mode; the zh-CN interface and the light colour scheme; a real French voice (none in this environment: Listening says
so and dictation is unavailable); a real phone, a finger long-press selection and touch keyboard; "I missed it" in
Listening (only the Reading quick save was walked); the dictionary with a real file (walk 3 used a synthetic one); content error reports; Anki
export; the Docker image and compose files; a second real day.
