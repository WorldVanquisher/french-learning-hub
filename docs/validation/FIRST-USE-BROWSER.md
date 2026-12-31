# First use on an empty database, in a real browser

Two walks are recorded here. Both used `scripts/validation/first_use/walk.mjs` on a new, empty database.

1. **2026-12-30, round FLHR22, lane `flh-firstuse`.** Base v1.4.1 (`d26e037`), none of the first-wave lanes merged.
2. **2026-12-31, round FLHR26, lane `flh-firstuse2`.** Base `686f311`, with the first-wave work merged: the starter
   course on Home, saving a selected word (migration 026), content error reports (025), one-click save of a missed
   Reading question, click-a-word lookup. The walk follows acceptance item A1.

## Browser and instance (both walks)

- Browser: Chrome for Testing headless shell, `--version`: Google Chrome for Testing 159.0.8154.6, driven by
  `playwright-core` 1.49.1 on Node 22.23.5. No Safari, no Firefox, no real phone.
- Instance: `go build ./cmd/server` of the tree, a new empty SQLite file per run, `LISTEN_HOST=127.0.0.1`, a free
  port above 18600, `READING_PROVIDER`, `WRITING_PROVIDER` and `LISTENING_PROVIDER` set to `disabled`, the
  workbench built with `vite build` and served by the server (`-web-dir`). Every request to a host other than the
  instance is blocked and counted: 0 in the runs reported here. No dictionary file was configured. The daily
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
   comes later in the page and was painted on top: `elementFromPoint` at the button returned the panel's text. The
   save bar now publishes its height as `--save-bar-height` on the box around it, the panel's `bottom` uses it, and
   the bar has `z-index: 2` for the case where both are clamped to the top of a text that starts at the fold.
   `SavePhraseScope.tsx`, `components/WordLookup.css`, `styles.css`; tests in `SavePhraseScope.test.tsx` (red before,
   red again with the change reverted). With the dictionary file configured the panel is taller; that case was not
   walked, and in the clamped case the panel's lower part is under the bar until the page is scrolled.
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
   second click of a double-click). Tests in `SavePhraseScope.test.tsx` and `WordLookup.test.tsx` (red before, red
   again with the change reverted). With a dictionary file (`WITH_DICTIONARY=1`, 13 synthetic entries), phone 375×812:
   the walk's first-screen tap now shows the meaning (before: no answer).

**Known remaining limit, seen with a dictionary file on the desktop:** in Listening, after "Reveal" and "Show the
full transcript", a double-click on line 1 (which sits near the bottom of the screen) makes the first click open the
lookup panel; the panel, now sticky, is clamped onto that line and the second click lands on the panel's own text
("Click" selected instead of the word), so no Save word button appears (step 18 blocked in that run only; phone and
no-dictionary runs pass). Not fixed.

Not fixed, recorded in the lane handoff for their owners: Review Today has no source for saved words; Home →
Open Vocabulary lands on a page titled "Mistake Notebook"; on the phone the first screen of that page is the empty
"My vocabulary" card, and the "Saved from texts" card with the word is below it.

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
Listening (only the Reading quick save was walked); the dictionary with a real file; content error reports; Anki
export; the Docker image and compose files; a second real day.
