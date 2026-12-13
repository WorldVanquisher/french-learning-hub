# v1.4 workbench in a real browser

Date: 2026-12-13. Lane `flh-browser2` (round FLHR9-20261213). It follows lane
`flh-browser` (FLHR8), whose browser could not start; this is the first run of
the walkthrough against pages.

**Result:** the v1.4.0 / v1.4.1 workbench steps below were run in a real browser.
After script corrections and four product fixes (below), every step passes at
1280×800 and 390×844, in the dark and the light colour scheme, with no request to
any host other than the throwaway instance and no console error. Several things
were not checked at all (last section).

## Browser and instance

- Browser: Chrome for Testing headless shell (`chrome-headless-shell --version`:
  Google Chrome for Testing 159.0.8154.6), driven by `playwright-core` 1.49.1 with
  Node 22. No Safari, no Firefox.
- Instance: `python3 -B scripts/release/tryout.py --keep <new directory>`: a
  throwaway server and the Vite workbench on a loopback port, every provider off,
  the try-out's synthetic samples (4 questions, 2 listening scripts, 2 notebook
  mistakes with 1 marked for retry, 1 Speaking take, 1 reading passage, 1 writing
  task). It was stopped with SIGINT afterwards. The daily instance and its data
  were not touched.
- Every request to a host other than `127.0.0.1` was blocked and counted: 0 in
  every run reported here.

## What was walked

`scripts/validation/v14_workbench/walkthrough.mjs`: 12 steps, each at both window
sizes, with a no-horizontal-scroll check after every step. Run once per colour
scheme (`SCHEME=dark`, `SCHEME=light`): 24 step-runs per scheme, 48 in all.

1. Home: heading and the Mistake Notebook entry.
2. This week: previous week, next week (unavailable on the current week), the
   last 8 weeks (8 rows, each a date range once loaded, no header word broken
   across lines).
3. French character bar: é inserted at the cursor of the search box.
4. Record totals line and the JSONL link (the download answers and every line
   parses as JSON).
5. "Have I asked this before?": the Earlier questions block appears.
6. History export options: the panel opens from Review Today; "Original text" is
   disabled until "Everyday questions" is ticked.
7. Listening: a `.srt` file becomes two timed lines in the transcript box.
8. Reading: a `.md` file fills the passage form.
9. Notebook retry, with the mouse: the word differences ("You typed:") appear.
10. Notebook retry with the keyboard alone: Enter on the Retry session tab, Tab to
    Start, type, Tab to Reveal, Space on "I had it", Tab to Finish; every Tab stop
    must show a focus ring.
11. Notebook Practice: select a mistake, preview, Ctrl+Enter approves, practise
    now, the word differences appear.
12. Dictation (the try-out's imported script lesson): Play hands a sentence
    to the speech engine, Ctrl+Enter checks and shows the original sentence,
    Alt+Down and Alt+Up move to the next and back to the previous sentence, and
    focus stays in the answer box. **The speech engine was a stand-in** injected
    into the page; it records what it is asked to say and "plays" at once. No real
    voice was used.

`scripts/validation/v14_workbench/tour.mjs` visits all 13 workbench screens per
configuration, saves a full-page screenshot and a true-size first-screen
screenshot of each, and reports horizontal scroll, text cut off by its box,
controls with no focus ring on the first 14 Tab stops, text below WCAG contrast
(4.5, or 3 for large text), and, in Chinese, runs of English words outside French
sample text. Configurations: English × {dark, light} × {desktop, phone} and Chinese
× {dark, light} × {desktop, phone} (8), plus the Endfield preview theme × {dark,
light} × {desktop, phone} (4): 12 configurations, 156 screens. Its own self-test
(`SELFTEST=1`) plants a low-contrast text, a cut-off box and a button without a
focus ring; the audit reported all three.

Final audit result: all 156 screens loaded; 0 horizontal scroll, 0 cut-off text,
0 missing focus ring, 0 contrast hits, 0 foreign requests, 0 console errors. The
Chinese runs report 38 English-word runs per configuration. I read them all: the
brand name "French Learning Hub", French sample titles without accents, a raw
reason code on Review Today, state names such as CURRENT SAME, retriever names,
the stored "Source: authored script…" line of a saved record, the English notice
and descriptions of the mock-exam forms (text served by the backend), and
"front matter" inside a Chinese sentence. None is a missing catalog entry.

These audits are leads for a person looking at the screenshots, not proof. I
opened the screenshots of every kind of screen (home, Review Today, records,
library, listening lesson with dictation, reading, writing, speaking, notebook
retry and practice, mock exam, inspector, experiments) in at least one
configuration; I did not open all 156.

## Findings and fixes

First run of the lane's earlier script: 4 of 9 steps passed at each size. The
five red steps were script errors (wrong expectation, not product errors): a
ready "last 8 weeks" row is named by its dates and shows "This week" only while
loading; the history export lives on Review Today; the workbench keeps visited
screens mounted, so the first file input on the page was the Records one; the
retry session sits behind its tab.

Product defects found by the walk, fixed in this change (each with a test that
failed first):

| Defect | Where | Fix | Evidence |
| --- | --- | --- | --- |
| Retry session: after Start, Reveal, Next or Finish the pressed button is replaced and keyboard focus falls to `<body>` | `web/src/pages/MistakeNotebook.tsx` | the item heading takes focus when the item changes, the revealed reference when it is shown | vitest (red before, green after) and the keyboard-only walkthrough step |
| React warns "two children with the same key" whenever a lesson's transcript and exercise have the same number (both are 1 in a fresh database) | `web/src/pages/Listening.tsx` | keys prefixed `transcript-` / `exercise-` | vitest; the console of the browser run |
| On a phone the week tables break header words ("Producti-on", "Reviewe-d", "Feedbac-k") | `web/src/styles.css` | columns size to their longest word; the existing scroll region takes any excess. `LearningWeek.test.tsx` pinned the old rule, its two CSS lines now pin the new one | real-browser `brokenWords` assertion (red on the old CSS) |
| Endfield preview theme: sidebar group labels are #5c5c5c on #161616 (2.71:1) | `web/src/theme-endfield.css` | one rule, label colour #b8b8b4 | tour contrast audit (4 hits per screen before, 0 after) |

Seen and not fixed (backend-provided text or owner's contracts; listed in the
lane's RESULTS): Review Today shows the raw reason code (for example
`review_without_feedback`, or `ladder n=2 …`) in both languages; the mock-exam
notice and form descriptions are English under the Chinese interface; Writing
shows the English kind words `email` / `message` under the Chinese interface.

## Not walked

- A real speech voice: whether the browser offers a local French voice, how it
  sounds, and "Read the whole text aloud".
- Screen readers (focus rings and focus placement were checked, not what is
  announced).
- Safari, Firefox, a real phone or its on-screen keyboard (390×844 is a window
  size in desktop Chrome, not a phone).
- The history export download and the history check of a file; only the options
  of the panel.
- Reading (`Reading.tsx`), Recall Practice, Vocabulary and Learning Week were
  visited by the tour and the walkthrough but their behaviour was not exercised
  beyond what is listed above; other lanes were changing them.
- The reduced-motion setting was on for every run; animated states were not seen.
- Sign-in, the public demo, Windows, real providers.

## To run it again

    python3 -B scripts/release/tryout.py --keep <new directory>
    BASE=http://127.0.0.1:<port>/ CHROMIUM=<chrome or headless shell> PW=<dir with node_modules/playwright-core> \
      OUT=<screenshot dir> SCHEME=dark node scripts/validation/v14_workbench/walkthrough.mjs
    BASE=… CHROMIUM=… PW=… OUT=… LANG_CODE=zh-CN SCHEME=light SIZE=phone node scripts/validation/v14_workbench/tour.mjs

`walkthrough.mjs` takes `STEPS=a,b` to run some steps only. Exit codes: 0 all
passed, 1 a step failed, 2 a refused address (the daily 8080 and the dev 5173
are refused), 3 the browser could not start. Screenshots are not committed.

## Second walk: features merged after the first (2026-12-13, lane `flh-browser3`, round FLHR13)

`scripts/validation/v14_workbench/newfeatures.mjs` walks five features that had only been tested in jsdom, on the working
tree after the "where a sentence can be heard" documentation change (the v1.4.1 notes). Same browser as above (Chrome for
Testing headless shell 159.0.8154.6, `playwright-core` 1.49.1, Node 22). Instance: the same server binary and Vite
workbench on loopback ports, started by hand rather than by `tryout.py`, because saved Vocabulary and a completed Writing
feedback need an extraction and a Writing provider; both were pointed at local stand-in providers
(`scripts/demo/vocabulary/stub_extractor.py`, plus a copy of it that also answers the Writing feedback request with
`internal/writing/testdata/invitation_feedback.json`, every correction set to one category). The try-out's own samples
were loaded first. Synthetic data only; the daily instance was not touched; 0 requests to any other host or port.

Steps, each at 1280×800 and 390×844, each in dark and light, English and Chinese, once with a speech engine that reports
no voice and once with a stand-in engine (20 step-runs per configuration):

1. Reading: the "Mark my saved words" switch starts off, shows no mark; turned on by Space it marks the saved words
   (`apporter`, `en revanche`, ...); Enter on a mark opens its detail, Escape closes it and returns focus to the mark;
   turning the switch off removes the marks. (Focus returns to the same mark that was opened.)
2. Vocabulary: three words ticked for a cloze round, Start, the answer box has focus, the sentence shows a blank, Enter
   checks and shows the saved sentence, focus moves to Next, the typed answer stays, the round finishes on its heading,
   "End the cloze round" returns to the list.
3. Knowledge Library: two Concepts ticked (Start disabled until two), setup lists the offered questions, one is chosen,
   typing, Reveal, Recalled, the summary line.
4. Review Today / This week: "Repeated mistakes" is closed until opened, opens by Enter, lists the category with its
   times; the script accepts either a quoted item or any button in the block as the item.
5. Aloud: with no voice, the "no local French voice" note shows exactly once with all suggested wordings open, no Listen
   button is offered and `speak` is never called, and after leaving and returning it is shown at most once (the script does
   not require that it is shown again). With the stand-in
   engine: Listen by keyboard speaks the suggestion's text, Stop cancels, a second sentence read to its end turns its
   button back to Listen, leaving the section cancels the reading, and in the Mistake Notebook Listen after Reveal makes one
   more `speak` call (the text is not compared) and Finish cancels it.

A visible focus ring was checked (the script presses a key before `focus()` so the ring is the keyboard one) on: the
saved-word switch and the first mark, the first cloze tick box and Next, the "Repeated mistakes" button, and the first
Listen button (stand-in engine). It was not checked on the recall-practice controls, the Start buttons, Reveal or the
other buttons.

**Result:** 20 of 20 step-runs passed in each of the four configurations (dark/light × English/Chinese), 80 in all; 0
foreign requests; 0 console errors; no horizontal scroll after any step. No product defect was found, so no product
file changed in this lane. A first Chinese run was in fact English (wrong storage key in the script); it was corrected
(`flh.ui-locale.v1`) and the Chinese runs repeated before the numbers above were taken.

Looked at by eye (screenshots, not all 80): Reading with a mark open (phone, dark, English and Chinese), Review Today
with the Repeated mistakes block open (phone, light English and dark Chinese), the Chinese Vocabulary list with cloze
ticks (phone, light), the Writing feedback with suggestions (desktop, dark). I saw no overlap, cut-off text or untranslated
catalog text in those. I did **not** run the contrast / cut-off / focus-ring audit of `tour.mjs` on these states (marks on,
block open, cloze round, recall setup), and did not open the other screenshots.

Not walked: a real French voice (still none on this machine; the stand-in engine proves only what the page asks for),
screen readers, the Endfield preview theme in these states, the reduced-motion-off case, Safari, Firefox, a real phone.

Run it again (instance needs saved Vocabulary with examples, a Reading passage containing some of those words, a
completed Writing feedback with two or more corrections in one category, and a Mistake Notebook item marked for retry):

    BASE=http://127.0.0.1:<port>/ CHROMIUM=<chrome or headless shell> PW=<dir with node_modules/playwright-core> \
      OUT=<screenshot dir> SCHEME=dark LANG_CODE=zh-CN node scripts/validation/v14_workbench/newfeatures.mjs

Exit codes as above; `STEPS=reading-marks,aloud` runs some steps.
