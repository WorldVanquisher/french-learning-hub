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

zh-CN (superseded by the next section): not a fifteen-day walk. A separate check on its own empty database at 375×812 in Simplified Chinese
(day 1 done through the same requests the pages send: import, a saved writing version, a reading miss with the
typed answer) found "继续第 2 天" on the first screen, only day 1 ticked "✓ 做过", the tick sentence in Chinese,
Continue saying "上次做：" and not "开始于", and in the Mistake Notebook "保存于 2026年12月31日",
"入门课程 · Jour 1 · …，第 1 题" and the typed answer; 0 foreign requests.

## Fifteen days in Simplified Chinese (F34A, 2026-12-31)

`days15.mjs` now takes `LOCALE=en|zh-CN` (default `en`). With `zh-CN` the script chooses 简体中文 in the Language
menu on day 1, as a learner would, and the browser runs with locale `zh-CN`. Every control and message it looks for
is built from the workbench's own catalogs (`web/src/i18n/<locale>/*.ts`, read when the script starts), so the same
steps run in either language; no product change was needed for the script. In Chinese, each step also lists
interface text that looks untranslated (English words outside French content; stored English explanations shown
under `lang="en"` are left out) or badly joined (double spaces, half-width punctuation next to Chinese, an unfilled
`{placeholder}`). Screenshots and the JSON get the prefix `zh-`.

Same headless shell (Google Chrome for Testing 159.0.8154.6), `playwright-core` 1.49.1, Node 22.23.5, every
provider disabled, a new empty database per run, server and browser on 127.0.0.1 only, the day change by
`shift_days.py` (118 timestamps moved after day 1, 287 after day 14, in every run below).

| Run | Build | Steps | Foreign requests | Console errors | Exit |
| --- | --- | --- | --- | --- | --- |
| zh-CN phone 375×812, 15 days | base | 149/149 ok | 0 | 0 | 0 |
| en phone 375×812, 15 days | base | 149/149 ok | 0 | 0 | 0 |
| zh-CN phone 375×812, 15 days | with the fixes below | 149/149 ok | 0 | 0 | 0 |
| zh-CN desktop 1280×800, 15 days | with the fixes below | 149/149 ok | 0 | 0 | 0 |
| en phone 375×812, 15 days | with the fixes below | 149/149 ok | 0 | 0 | 0 |

In Chinese, every day: Home offered "继续第 N 天" on the first screen (day 1: "开始第 1 天"), earlier days ticked
"✓ 做过"; Continue listed the previous day's items with "上次做："; the Mistake Notebook link opened 错误 and items
showed "保存于 2026年12月31日"; Vocabulary "从文字收藏的词（n）" matched the server's count; Review Today was worked to
"目前都完成了". The only script finding left (both languages, days 2–15): Review Today is empty at the start of each
day (a scheduling rule, not changed here).

Found in Chinese and fixed (catalog tests first; each failed on the base catalog):
- A Review Today card said "你在 2026-12-31 把它标记为重做。" above "……标记为重练。", and the notebook's button is
  "标记为重练". Every "marked for retry" message now says 重练.
- The Vocabulary-tab empty state of a concept kind said "在 Concept Review 里"; the navigation calls that view
  "概念审阅". It now says "在“概念审阅”里".
- The Reading save hint quoted the button as "没答对"; the button (and the Listening hint) say "我没答对".

Found and not changed: day 1's Reading shows "没有推断题：A2 first day: direct comprehension questions only." (the
starter pack's `no_inference_reason` has no Chinese text); Review Today dates the reason as "2026-12-31" while Home
and the notebook write "2026年12月31日" (the same split exists in English).

Also fixed in this round: Home's "Continue where you left off" compared RFC 3339 times as text, so a time with
fractional seconds or an offset could be ordered wrongly; it now compares instants (`Date.parse`).

Not exercised: a real phone, Safari or Firefox, audio, Speaking, feedback requests, a dictionary file, and the
1280×800 run on the base build.


## Re-run after the outside check's findings (F35A, 2026-12-31)

`days15.mjs` now also walks four of the outside check's findings, each as its own step with its own screenshot
(`dayNN-phone-f35a…png`); a check that does not hold is a finding of kind `wrong`:

| Finding | Day | Step | What the run showed |
| --- | --- | --- | --- |
| 1: removing a saved word moved Continue back to Jour 1 | 9 | `f35a1-unsave`, `f35a1-continue` | the word saved from day 1's reading (“Montréal”) removed from Vocabulary; Continue then listed Jour 9 · Contester une facture / Jour 9 · Au service à la clientèle / Jour 9 · Votre facture de cellulaire |
| 2: the learner's own task lost to the course | 2 | `f35a2-own-task`, `f35a2-own-draft` | own task “Ma lettre à Camille” added before day 2's writing, its version 1 saved after day 2's draft; Continue listed Ma lettre à Camille / Jour 2 · À la caisse / Jour 2 · La circulaire de l'épicerie |
| 3: a false “Not saved” after a lost response | 3 | `listening` (day 3), `f35a3-resend` | Listening one-click save with “Include my answer” ticked; the first response dropped in the browser (`page.route`: the request is sent with `route.fetch()`, so the server stores it, then the page gets `route.abort("failed")`); the page said the outcome is unknown. The answer changed and Save pressed again: “This item is already saved as learning record #6 (in your Mistake Notebook). Nothing new was saved.”, no “Not saved”, keyboard focus on the saved message (`role="status"`) |
| 5: the notebook opened at Grammar from other entries | 5 | `f35a5-home-card`, `f35a5-today-open`, `f35a5-today-history` | each after Home → Open Grammar: the Home card “Open the Mistake Notebook”, Review Today's “Open the Mistake Notebook” and its history link “Mistake Notebook” each opened the notebook with Mistakes pressed |

Run: phone 375×812 (touch emulation), locale `en`, 15 days, a new empty database, the same headless shell, Node
22.23.5 and `playwright-core` 1.49.1 as above, every provider disabled, server and browser on 127.0.0.1 only. Result:
157/157 steps ok, 0 foreign requests, exit 0. Two console errors, both on day 3 and both caused by the step: the dropped
request (`net::ERR_FAILED`) and the second save's `409` (`source_already_saved`, shown as already saved).
`shift_days.py` moved 118 timestamps after day 1 and 289 after day 14. The only other finding (days 2–15): Review
Today is empty at the start of each day (scheduling, not changed). An earlier run of the same build stopped on day 5
because the script read the Grammar tab's state before it was set (fixed in the script, then the run above).

Not exercised in the browser: finding 4 (the Continue empty-state sentence; a unit test covers it) and finding 6
on Reading (a unit test covers Listening and Reading; the run checked focus on Listening only); desktop size; zh-CN.
