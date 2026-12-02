# FLH-157 — Local French read-aloud, sentence dictation and spelling hints

Owner request (2026-12-02): add the missing everyday learning features and a few
differentiating ones. This item is the one selected from that day's feature
draft: listening to French (read-aloud), dictation, and a French-specific
description of what differs.

`AGENTS.md` lists "Speech processing" as out of scope unless explicitly
requested. This item treats the owner's request as that request, for **browser
speech output only**: no recording, no recognition, no audio file, no model.
That reading awaits the owner's confirmation, so the change is kept separable.

## Owner and files

One implementation owner, in an isolated working copy.

- New: `web/src/speech/`, `web/src/pages/dictation/`,
  `web/src/pages/Dictation.tsx` and its tests,
  `web/src/i18n/{en,zh-CN}/dictation.ts`.
- Changed: `web/src/pages/Listening.tsx`, `web/src/App.tsx` (tells the kept
  Listening section whether it is shown), the catalog entries, the listening
  catalogs, `web/src/styles.css`, `web/src/demo/DemoBuild.test.ts` (one added,
  stricter check), user documentation.
- No Go code, route, migration, setting, dependency or pack JSON.
- Contract and `AGENTS.md` changes are handed over as patches.

## Scope

1. Only voices whose `lang` is French and whose `localService` is `true` are
   used; `fr-FR` first. Every utterance names its voice. With no such voice the
   page says so and calls `speak` zero times.
2. A lesson with a transcript offers a read-aloud of the whole transcript, line
   by line in order, without showing any line. Speaker names are not read; with
   two or more qualifying voices, speakers alternate between them.
3. A dictation panel, closed by default: pick a sentence, play it (normal or
   slow), type, check; only then the sentence and the word differences show.
4. Differences are described by a pure function as hints ("may be…"), never a
   score or percentage.
5. After a check with differences, the learner may save a learning record with
   their own note through the existing `POST /captures` (`source: manual`, no
   `source_ref`); the typed text is included only when ticked.

Not included: server routes, networked or paid speech synthesis, audio files,
recording or recognition, public demo or invite script changes, stored dictation
results, scheduling, statistics, read-aloud outside Listening.

## Acceptance checklist

| # | Check | Test |
|---|---|---|
| A1 | Given remote `fr-FR`, local `en-US`, local `fr-CA`, only `fr-CA` is used; remote French only → unavailable and 0 `speak` calls; no `speechSynthesis` → no error, unavailable | `speech/frenchVoice.test.ts`, `pages/Dictation.test.tsx` |
| A2 | Opening a lesson plays nothing; Stop, unmount, another lesson and another section call `cancel`; StrictMode queues nothing twice | `pages/Dictation.test.tsx` |
| A3 | Whole read-aloud queues lines in order and no script line text is on the page | `pages/Dictation.test.tsx` |
| A4 | The sentence is not on the page before Check; dictation without saving makes 0 `fetch` calls and adds nothing to `localStorage`/`sessionStorage` | `pages/Dictation.test.tsx` |
| A5 | Table tests: identical (case, curly apostrophe, punctuation); a/à; et/est; été/ete; ça/ca; parlé/parler; parle/parlent; petit/petite; l'heure/lheure; est-ce/est ce; 10/dix; missing word; extra word; empty input; a typo; a different word | `pages/dictation/diagnose.test.ts` |
| A6 | `POST /captures` only on the explicit click; no `source_ref`; no typed text unless ticked; a resend after a lost response uses the same `capture_id` | `pages/Dictation.test.tsx` |
| A7 | `npm run typecheck`, `npm test` (incl. the demo build test and catalog parity), `npm run build`, `doc_facts.py check` pass; no Go file changes | evidence |
| A8 | A server on a temporary database and loopback imports `ls-wb1-u01` and serves the lesson; the process is stopped afterwards | evidence |
| A9 | The report states what is unverified: whether a real browser has a local French voice, and how the synthetic voice sounds | report |

Cut order if time runs short: per-speaker voices, the slow rate, saving a
record. Voice filtering and hiding the sentence until Check are never cut.

## Rollback

Revert the commits of this item; there is no stored data of its own and no
schema. Records a learner saved are ordinary captures and stay.
