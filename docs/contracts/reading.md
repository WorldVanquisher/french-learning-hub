# Exam Reading v1

Contract for reading lessons, passages, authored pack and generated exercises.
Moved unchanged from `AGENTS.md` (lines 637–651 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Exam Reading v1 (private workbench)

- Migration 016: `reading_lessons` (learner or authored; source link stored,
  never fetched), `reading_passages` (versions of paragraphs `p1…`, exact
  wording), `reading_exercises` (against one passage version; `authored:<pack>`,
  `openai:<model>:reading_exercise_v1` or `anthropic:<model>:reading_exercise_v1`), `reading_preparations` (the Daily
  Listening attempt-first recovery rules). Contract: `docs/ARCHITECTURE.md`
  §4.5, A.17.
- `internal/reading/pack/reading_pack_v1.json` is embedded and validated at startup
  (`domain.ParseReadingPack`). Importing an example makes no model call.
  `READING_PROVIDER=openai` (reuses `OPENAI_*`) or `READING_PROVIDER=anthropic`
  (reuses `ANTHROPIC_*`; default `disabled`) enables one explicit generation per
  click.
- Every evidence excerpt must occur exactly once in its paragraph; the UI
  highlights it only after reveal. The passage stays visible; answers,
  explanations and highlights stay hidden until reveal. A missed point is a
  capture (`source: manual`) on explicit confirmation only. Never in the
  public demo.
- "Mark my saved words" (Reading passage switch, off by default): reads
  `GET /vocabulary` only after it is switched on; marks the passage only, never
  questions, answers or evidence quotes, and never from an exercise; adds no
  route, migration, setting or stored data; no lemmatisation; at most 2000 terms.
  Never in the public demo (Reading is not provided there).
  A passage holds at most one open card: opening a word closes the one open
  before (and stops a sentence being read aloud), and switching the marks off
  closes it, so switching them on again shows no card. Esc or Close inside a
  card puts the focus back on the word that opened it (on the switch if that
  word is no longer marked). The open word is kept in a small store
  (`SavedWordsOpenScope`) that each paragraph subscribes to for its own key, so
  opening a card redraws at most two paragraphs.
- A `.txt` or `.md` file the learner picks fills the passage form in the
  browser (from Markdown without front matter and wikilink brackets). The file
  is not uploaded or stored, nothing is cut short, and saving is the same
  explicit request as typed text.
