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
- "Make practice" (Mistake Notebook, `practice_draft_v1`) builds page-only
  drafts from stored source text, never generated, and keeps each draft's
  source revision. Approval is the existing retry save, one mark per record.
  Do not persist edited prompts without the owner's migration
  (`docs/validation/NOTEBOOK-PRACTICE.md`).
- `GET /learning-week` and `?zone=` on Review Today: derived counts in the
  learner's IANA zone (one item per kind and day; no share below 20 actions).
