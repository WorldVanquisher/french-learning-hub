# Fifteen days of the starter course, in a real browser

Round FLHR32, lane `flh-15days`, 2026-12-31. Base: v1.5.0 (`2dd9e44`). Script:
`scripts/validation/first_use/days15.mjs` (how to run it is in its header). Only what was run is written here.

## What was run

- Browser: Chrome for Testing headless shell, `--version`: Google Chrome for Testing 159.0.8154.6, driven by
  `playwright-core` 1.49.1 on Node 22.23.5. No Safari, no Firefox, no real phone.
- Instance: `go build ./cmd/server` (Go 1.26.5) of the tree, the workbench built with `vite build` and served by the
  server (`-web-dir`), `LISTEN_HOST=127.0.0.1`, a free port above 18600, `READING_PROVIDER`, `WRITING_PROVIDER`,
  `LISTENING_PROVIDER` and `SPEAKING_PROVIDER` set to `disabled`, no dictionary file. **A new, empty SQLite file
  per size.** Every request to another host is blocked and counted: 0 in both runs. No step needed a model service.
- Two runs, one per size: `SIZE=desktop` (1280×800) and `SIZE=phone` (375×812, touch emulation, device scale
  factor 2). One browser context (one profile) for all fifteen days of a run; each day starts with a fresh load.
  Browser locale `en-US`, time zone `America/Toronto`.

### Each day N (in this order)

1. Home (day 1: Add the 15-day starter course). Record which day Home offers and what "Continue where you left off" shows.
2. From day 2: carry-over checks against the server (saved words, notebook items, Review Today before any work) and
   the Vocabulary page's "Saved from texts (n)".
3. Home → Open the reading of day N: save a word (desktop: mouse double-click; phone: the selection is set by
   script on the word's range, see `FIRST-USE-BROWSER.md`), type a wrong answer to question 1, Reveal, I missed it,
   Save to Mistake Notebook.
4. Home → Open the listening of day N: type a wrong answer, Reveal, I missed it, Save as a learning question… (there
   is no one-click save on Listening), Show the full transcript, save a word.
5. Home → Open the writing task of day N: type a draft (61 words), Save as version 1.
6. Mistake Notebook → Mistakes: mark today's two misses for retry; Retry session: Start, type, Reveal, Not yet,
   Next/Finish.
7. Review Today: work the list to "All done" with Done for today.
8. End of the day: `shift_days.py` moves every stored timestamp one day back.

### "The next day"

The server reads the real clock (`time.Now`) and has no setting or test hook for another time. At the end of each
day `scripts/validation/first_use/shift_days.py` moves every stored RFC 3339 timestamp of the throwaway database one
day back (118 values after day 1, 287 after day 14, in both runs). Rows of tables with a no-update trigger keep
their date: `saved_phrases` and `saved_phrase_events` (saved words) were **not** moved, so every saved word
is dated the day of the run. The pages under test did not show saved-word dates. This checks what the pages make of stored dates. It does not
check the server's clock, a real overnight, or a time-zone change.

## Result

| Size | Steps | ok | blocked / failed | horizontal scroll | console errors | foreign requests | script seconds (sum) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Desktop 1280×800 | 149 | 149 | 0 | 0 | 0 | 0 | 200.7 |
| Phone 375×812 | 149 | 149 | 0 | 0 | 0 | 0 | 201.2 |

Every step could be done at both sizes on all fifteen days: 30 words saved, 30 learning records (15 one-click
Reading saves, 15 Listening learning questions, all 30 in the Mistake Notebook), 15 writing drafts, 15 retry
sessions, Review Today worked to "All done" every day. Counts on the second and later days matched the server
(Vocabulary "Saved from texts (n)" = `GET /api/saved-phrases` on every day). The learning-week table on Review Today
on day 15 showed 1 production practice and 4 reviewed per day for the seven listed days, which matches what was done.

### What the learner meets (found by the script, confirmed on the screenshots)

- **Home never moves past day 1.** On every day the starter section offers "Start day 1" and the fifteen-day list has
  no done mark. On the phone, today's "Reading" button was below the first screen from day 2 on (13 of 15 days); on
  the desktop from day 12 on (4 of 15).
- **"Continue where you left off" points at day 1 for all fifteen days**, with "Started <the day the course was
  added>". Right after adding the course (before any practice, after a reload) it already lists Jour 1 Listening,
  Reading and Writing as started ("Started Dec 31, 2026 · 0 saved versions"). Cause: it orders by the record's
  `created_at`; the import gives all 45 records the same time, and day 1 has the highest ID.
- **Review Today never brings anything back by itself.** At the start of days 2–15 it was empty: Done for today
  removes the retry mark, and nothing else in the queue is about yesterday. The 30 saved words never appear there.
- The Mistake Notebook link reopens the tab used last (Vocabulary, after the carry-over check), not Mistakes.
- The Mistakes list shows no date on items: after fifteen days, 30 items with no day on them.
- Listening has no one-click "Save to Mistake Notebook" after I missed it (Reading has); it needs a typed question.
- Found on the screenshots and fixed in this lane (frontend tests first, each fix reverted once to see its test fail):
  - A Review Today card named the same day twice in two formats ("You marked this for retry on 12/31/2026." and
    "… marked for retry on 2026-12-31."). The reason line now uses the zone's calendar day, the same day and format
    as the Based on line.
  - Review Today's history line said "History (not listed here): 10 saved mistakes" with 2 of the 10 listed above it.
    The count includes the listed items (the backend's rule), so the wording now says so.
  - The end of a retry session said "To take items you had off the retry list, remove them below." when nothing was
    listed below (no card marked I had it). That sentence is now shown only when the list below it is there; the
    Make practice run's end screen, which never has such a list, keeps only "Nothing about this session was saved."

Not exercised: a finger long-press and the phone's native selection handles, a real touch keyboard, any audio or French
voice, Speaking (provider off), feedback requests (provider off), a dictionary file, and the Simplified Chinese UI.

The table above is the walk on the base build. The walk was then run again, both sizes, each on a new empty
database, with the workbench rebuilt after the three fixes: 149 of 149 steps ok at each size, 0 console errors, 0
foreign requests. Review Today then showed "You marked this for retry on 2026-12-31." over "… marked for retry on
2026-12-31." and "Saved so far, including anything listed above: 10 saved mistakes, 0 Speaking takes." (day 5).

## Re-run after "the starter course remembers the day" (F33A, 2026-12-31)

Same script (`days15.mjs`, with checks added for the items below), same headless Chromium, every provider
disabled, a new empty database per run, server and browser on 127.0.0.1 only.

| Run | Steps | Foreign requests | Console errors | Exit |
| --- | --- | --- | --- | --- |
| desktop 1280×800, 15 days | 149/149 ok | 0 | 0 | 0 |
| phone 375×812 (touch), 15 days | 149/149 ok | 0 | 0 | 0 |

What the script checked on every day and found as expected (no finding raised):
- Home: day 1 "Start day 1"; from day 2 "Continue with day N" (N = that day), on the first screen at both sizes;
  every earlier day ticked "✓ worked on", no later day ticked.
- Continue where you left off: right after adding the course it lists no starter item; from day 2 the first
  starter item is the previous day's, labelled "Last worked on …", never "Started …".
- Listening: "I missed it" offers the one-click Save to Mistake Notebook (used every day), with the
  "Include my answer" box (ticked by the script, as in Reading).
- Mistake Notebook: the navigation link opens Mistakes (Home → Vocabulary is visited first each day); items show
  "Saved <date>"; no "Reading lesson #…" source and no "Your answer was not saved with this item.".

The one finding left at both sizes, days 2–15: Review Today is empty at the start of each day (nothing returns
after Done for today). That is a scheduling rule, not changed here.

Limit: the dates shown as "Last worked on" were all the run's real date at both sizes, because saved words
(`saved_phrase_events`) refuse the update that moves dates back, and a saved word is the latest action of each
day. The order (the previous day first) was still right.

zh-CN: not a fifteen-day walk. A separate check on its own empty database at 375×812 in Simplified Chinese
(day 1 done through the same requests the pages send: import, a saved writing version, a reading miss with the
typed answer) found "继续第 2 天" on the first screen, only day 1 ticked "✓ 做过", the tick sentence in Chinese,
Continue saying "上次做：" and not "开始于", and in the Mistake Notebook "保存于 2026年12月31日",
"入门课程 · Jour 1 · …，第 1 题" and the typed answer; 0 foreign requests.
