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
