# Review Today, Make practice and learning week

Contract for derived Review Today queue, page-only practice drafts, learning-week counts.
Moved unchanged from `AGENTS.md` (lines 720–734 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Review Today (private workbench)

- `GET /review-today` (`review_today_v1`, `docs/ARCHITECTURE.md` §4.8.1) is
  derived on every read from the Speaking practice queue (started, incomplete
  exercises; not-started prompts are not due) and notebook items marked for
  retry (`retry_marked`); nothing is stored, scheduled or scored. Keep the
  order stable (priority, oldest, source, key) and saved history out of the
  queue (counted, linked). "Done for today" is the notebook's retry save; it
  never deletes a record. Never in the public demo. Demo seed:
  `scripts/demo/review_today/seed.py` (loopback, empty database only).
- "Last 8 weeks" under This week reads `GET /learning-week` for `weeks_ago` 0 to
  7, one at a time in one zone, only after the learner opens it: counts per week,
  no share and no score, nothing stored. A query string that cannot be parsed is
  `400` on `/learning-week` and `/review-today`. Review dates are calendar days
  that never rest on local midnight existing (some zones skip it).
- "Make practice" (Mistake Notebook, `practice_draft_v1`) builds page-only
  drafts from stored source text, never generated, and keeps each draft's
  source revision. Approval is the existing retry save, one mark per record.
  Do not persist edited prompts without the owner's migration
  (`docs/validation/NOTEBOOK-PRACTICE.md`).
  Practising shows the retry's word-level differences after Reveal and can repeat only the
  cards marked Not yet; answers and self-checks stay in the page.
- `GET /learning-week` and `?zone=` on Review Today: derived counts in the
  learner's IANA zone (one item per kind and day; no share below 20 actions).
  `?weeks_ago=` (0–52) moves the seven calendar days back; without it the
  response is the current week's, with the same fields (`cmd/obsidian-export` reads it), and
  `learning_week_v1` gains no field. Past weeks are derived too: nothing is
  stored.
- `GET /learning-week/repeated-mistakes` (`repeated_mistakes_v1`, `?zone=` and
  `?weeks_ago=` as on `/learning-week`) lists the correction categories that came
  back in the selected week and the three weeks counted with it, each with the
  stored items behind it (exact quote, day, draft or take, report id and 1-based
  item). It is a separate read-only route because `learning_week_v1` gains no
  field. A mistake is one correction item of a completed Writing or Speaking
  feedback report; the category is the provider's (validated against a closed
  list when stored), and `confirmed` only means the learner saved that very item
  to the Mistake Notebook. One quote in one category on one draft or transcript
  version counts once however many reports repeat it. An item whose quote is not
  in the text it names is neither counted nor listed, only reported in
  `ungrounded_ignored`. A category is listed when
  it occurs at least twice in the four weeks, once of them in the selected week.
  Listening and Reading notebook items have no correction category: counted
  apart (`uncategorised`), never guessed; unreadable reports and unreadable
  sources are counted or named apart. Counts only: no share, level, mastery or
  weakness score, nothing stored, no provider call. At most 10 items per
  category are listed, with how many more there are. The page block "Repeated
  mistakes" under This week reads it only after the learner opens it. Never in
  the public demo (not on its allowlist; `public_demo_allowed: false` in
  `docs/validation/R6-ROUTES.json`).
