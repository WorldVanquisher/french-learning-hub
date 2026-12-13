# Listening lessons and Daily Listening

Contract for Exam Listening Lesson v1 and the pull/prepare/notify daily flow.
Moved unchanged from `AGENTS.md` (lines 618–633, 798–821 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Dictation of saved sentences (Vocabulary, private workbench)

- Vocabulary offers "Dictate these sentences" beside the cloze start: the saved example sentences
  of the ticked words, at most 10 per round, picked by the same `takeTurns` as the cloze round.
  It is disabled, with the Listen buttons' explanation beside it, without a local French voice.
- Before Check a sentence has only "Listen once" / "Stop" and a box: the sentence is not on the
  page, in a button name or in the DOM (the hidden word list behind the round does not render its
  rows while the round is open). After Check: the saved sentence, `compareDictation`'s
  hints and Listen. No grade, score or "wrong". The end lists the sentences that differed and can
  repeat just those within the round.
- Browser only: no route, migration, setting or storage; nothing is sent or stored; leaving the
  round or the page stops the reading; not in the public demo. `VocabularyDictation.test.tsx`.

## Exam Listening Lesson v1 (private workbench)

- Migration 014 adds append-only `listening_materials` (YouTube link parsed as
  text, never fetched), `listening_transcripts` (learner-supplied segments;
  timestamps only where the source gave them) and `listening_exercises`
  (completed content or a non-secret failure code, with
  `openai:<model>:listening_exercise_v1` provenance). Contract:
  `docs/ARCHITECTURE.md` §4.3 and Appendix A.15.
- Optional `LISTENING_PROVIDER=openai` (default `disabled`, reuses `OPENAI_*`)
  enables one explicit `POST /listening/materials/{id}/exercises` per click. No
  transcript → 409 without a call; output is validated against that transcript
  (segment references, verbatim excerpts, no invented clock times); failures are
  stored, never retried. Reads and video links never call a provider.
- The UI hides transcript, answers and notes until reveal; answers and
  self-checks stay in component state. A missed point becomes a learning record
  only through an explicit `POST /captures` (`source: manual`). Never in the
  public demo: not on its allowlist, tables must be empty in demo artifacts.
- Do not download YouTube media, scrape captions or run ASR.
- A subtitle file the learner picks (`.srt`, `.vtt`) or text copied from
  YouTube's transcript panel is converted to transcript lines in the browser,
  into the transcript box only; FLH still downloads and scrapes no captions. The
  file is not uploaded or stored, nothing is cut short, and saving is the same
  explicit request as typed text.

## Daily Listening (pull, prepare, notify)

- One pull, `ListeningDailyService.Pull`, shared by "Pull now"
  (`POST /listening/pull`) and `cmd/listening-pull` (`/app/listening-pull`;
  `flh-daily.sh listening-pull [--scheduled]`), both built by
  `listening.NewServices`. The server runs no scheduler; `scripts/daily/systemd/`
  holds an example timer that agents must never install or enable.
- Opt-in parts, all `disabled` by default: `LISTENING_PLAYLIST_SOURCE=youtube`
  (official playlistItems metadata only, bounded, key in a header);
  `LISTENING_AUTO_PREPARE=daily` (needs `LISTENING_PROVIDER=openai`; at most one
  attempt per local day in `LISTENING_TIMEZONE`, shared by button, command and
  timer); `LISTENING_NOTIFY=telegram` (needs the daily preparation; title only,
  only for the lesson that pull prepared). Video IDs are recorded once; a new
  video waits for the learner's transcript and is never announced.
- Migration 015: `listening_pull_runs` (one running row, lease; interrupted
  when expired), `listening_playlist_items`, `listening_preparations`,
  `listening_notifications`. Attempts are inserted before the outside call
  (start rules in the same write transaction) and finished once. Explicit and
  pull preparations share one path.
- No automatic retry. A timeout or a lost response after sending is `unknown`;
  pulls never retry failed or unknown attempts; an explicit retry after an
  unknown outcome needs `confirm_unknown_retry`. Clients look a lost response
  up by its key before resending, and resend only the same key. Handlers detach
  the work from client cancellation. Contract: `docs/ARCHITECTURE.md` §4.4, A.16.
- Never in the public demo: demo startup refuses any part enabled, routes are
  not allowlisted, the four tables must be empty.

## Local read-aloud and dictation (FLH-157)

Added after the split.

- Browser speech output only. Only a voice whose `lang` is French and whose
  `localService` is `true` is given text, and every utterance names it; with no
  such voice `speak` is never called. Never use a networked or paid synthesis,
  produce or store an audio file, record, or recognise speech here.
- Playback starts only on a click and is cancelled on Stop, leaving the lesson,
  a failed re-read or another transcript, a hidden section and `pagehide`;
  closing dictation or picking another sentence stops that sentence. Reading a
  transcript shows none of its text; dictation shows a sentence only after Check.
- Dictation text and an unsaved record (with its capture ID) survive a re-read
  of the lesson; a script update or restore preview warns before they go.
- Dictation keys only check, move between sentences, stop the sentence being
  played and switch the "only sentences that showed differences" list; the page
  lists them. No shortcut starts playback (a play button still works from the
  keyboard, as a click), and shortcuts do nothing while an input method is
  composing. That list is page memory only and shows no count or percentage.
- The French accent bar (dictation answer, Writing editor, question field, and
  also the Speaking, Notebook Practice and record-search boxes) writes into its
  field through the owner's own change handler: no request, no browser storage.
  While an input method is composing it inserts nothing and shows a status line
  asking the learner to finish the word first (cleared when composition ends).
- What the learner types stays in component state: no request, no browser
  storage, no score or percentage; difference categories are worded as hints.
  The only write is an explicit `POST /captures` (`source: manual`, no
  `source_ref`; typed text only when ticked; one capture ID per form).
- "Mark my saved words" in a lesson's full transcript (the same component and
  switch as Reading, off by default, no stored state): shown only after the
  answers are revealed and **Show the full transcript** is open; reads
  `GET /vocabulary` only while it is on. It marks the transcript lines and
  nothing else: never the questions, options, reference answers, rationale,
  cited evidence lines, the script a reader opens before answering, or
  dictation (before or after a check). Matching is per transcript line (a saved
  phrase cannot span two lines) and, as in Reading, uses at most the first 2000
  saved terms (a notice says so); the list is read again each time the switch
  becomes active (e.g. after the transcript is closed and reopened). Transcript
  lines are memoised so typing in an answer does not rebuild the marks (the
  test counts redraws, it does not time them). The transcript holds at most one
  open card, closed by opening another word, by Esc or Close (the focus returns
  to the word) and by switching the marks off; opening one redraws at most two
  lines. Tests:
  `web/src/pages/ListeningSavedWords.test.tsx`.
- "Listen / Stop" (`web/src/speech/SayButton.tsx`) reads one stored sentence or
  word on a click, under the rules above: beside the Mistake Notebook reference,
  Writing's suggested wording, Vocabulary's saved words and examples, an opened
  Reading saved-word mark and the cloze sentence after Check. Never the learner's
  own attempt or quote; one reading at a time; stopped by Stop, a hidden or left
  section, a closed detail and `pagehide`; the no-voice note shows once per page.
- No route, migration or setting. Workbench only: never in the public demo
  build. Contract: `docs/ARCHITECTURE.md` §4.3.
