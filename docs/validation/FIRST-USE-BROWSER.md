# First use on an empty database, in a real browser

Date: 2026-12-30. Round FLHR22, lane `flh-firstuse`. Base: v1.4.1 (`d26e037`); no other lane's change was merged
into the tree that was walked.

**Result:** the script walks the first minutes of a learner on a new, empty database at 1280×800 and 390×844. The
loop the base can offer (read an authored passage, miss a question, keep the miss, mark it for retry, practise it,
open Review Today the next day) completes at both sizes. The loop of acceptance item A1 (keep one **word** from a
passage, practise it, see it in Review Today the next day) does not: there is no control to keep a word (three
steps BLOCKED at both sizes). One small empty-state fix was made (below). Nothing here says how long a person
takes: the script's seconds are automation time.

## Browser and instance

- Browser: Chrome for Testing headless shell, `--version`: Google Chrome for Testing 159.0.8154.6, driven by
  `playwright-core` 1.49.1 on Node 22.23.5. No Safari, no Firefox, no real phone.
- Instance: `go build ./cmd/server` of this tree, a new empty SQLite file per run, `LISTEN_HOST=127.0.0.1`, a free
  port above 18600, `READING_PROVIDER`, `WRITING_PROVIDER` and `LISTENING_PROVIDER` set to `disabled` (the others
  keep their defaults: rule-based analysis, extraction disabled), the workbench built with `vite build` and served
  by the server (`-web-dir`). Every request to a host other than the instance was blocked and counted: 0 in the
  runs reported here. The daily instance, its data and its Docker container were not touched.

## How it was run

`scripts/validation/first_use/walk.mjs` (usage in its header), once per size, each on a database that was empty at
the start:

    BASE=http://127.0.0.1:<port>/ DB=<dir>/app.db CHROMIUM=<browser> PW=<dir with playwright-core> OUT=<dir> SIZE=desktop|phone node walk.mjs

It records, per step, what is on the screen, whether the control for the next step was visible without scrolling,
the script seconds, and a screenshot. A missing control is `blocked`, not an error, so the script can be re-run
unchanged after other lanes merge; exit code 1 means some step was blocked or failed.

**"The next day".** The server reads the real clock and cannot be given another one. Between the sessions
`scripts/validation/first_use/shift_days.py` moves every stored RFC 3339 timestamp of the throwaway database one day
back (11 values in the final runs), and the last step opens Review Today in a new browser context. That checks
listing from stored dates. It does not check the server's clock, a real overnight, a time zone change, or any
scheduling that depends on a clock the server holds in memory.

## What was walked (final runs; screenshots and JSON were kept outside the repository)

| # | Step | Desktop | Phone |
| --- | --- | --- | --- |
| 1 | Open the app | ok | ok (first "Open …" button below the first screen) |
| 2 | Home → Open Reading | ok | ok |
| 3 | Open the first authored example | ok | ok |
| 4 | Select a word, save it as vocabulary | **blocked: no control** | **blocked: no control** |
| 5 | Answer question 1, reveal | ok | ok |
| 6 | "I missed it" | ok | ok |
| 7 | Save as a learning question → Save learning record | ok | ok |
| 8 | Open Mistake Notebook | ok | ok |
| 9 | Mark the miss for retry | ok | ok |
| 10 | Retry session opens | ok | ok |
| 11 | Home → Open Vocabulary: a saved word is listed | **blocked: empty** | **blocked: empty** |
| 12 | A practice round for saved words | **blocked: no saved word** | **blocked: no saved word** |
| 13 | Listening: import one workbook script and open the lesson | ok (list 1.5 screens down) | ok (list 2 screens down) |
| 14 | Next day: Review Today lists the marked miss | ok | ok |

Counts from the two runs: 11 steps ok and 3 blocked at each size; no horizontal scroll on any step; no console
error; no foreign request. For the 14 steps the next control was visible on the first screen 7 times at 1280×800 and
3 times at 390×844 (5 times below the fold there; the rest have no next control).

## Findings

Ranked, with the lane each belongs to, in the lane's handoff (`BLOCKERS.md`). In short: no way to keep a word;
"I missed it" keeps nothing until a second button is used; "Open Vocabulary" lands on a page titled "Mistake
Notebook"; on the phone the first screen has nothing to click; Listening shows an environment-variable hint and the
importable scripts sit below a long form; the empty Grammar/Vocabulary views gave no reason.

## Fix made

- Empty Grammar / Vocabulary / Unclassified views, with no search typed, now explain where a Concept comes from
  ("No Concepts of this kind yet. … a new database has none."), in English and Simplified Chinese; an empty search
  result keeps "No Concept in this view.". `web/src/pages/ConceptKinds.tsx`, `web/src/i18n/{en,zh-CN}/notebook.ts`,
  test `web/src/pages/ConceptKindsEmpty.test.tsx` (red before the change, red again with the change reverted).

## Not walked

Reading and Listening with a provider on; Writing, Speaking, Mock Exam beyond their first screen; the sign-in
mode; the zh-CN interface and the light colour scheme; a real French voice (none in this environment: the page
says so and dictation is unavailable); a real phone or touch input (the phone size is a 390×844 viewport only);
Anki export; the Docker image and compose files; a second real day.
