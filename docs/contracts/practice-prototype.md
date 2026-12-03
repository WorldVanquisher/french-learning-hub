# Practice prototype

Contract for the generated practice prototype and its parity checks.
Moved unchanged from `AGENTS.md` (lines 735–747 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Review Today (private workbench)

- The practice prototype (`web/src/prototype/`) reads a GENERATED module
  built only from the extraction lane's SEALED handoff (`build_fixture.py
  --handoff H`; never from its live tree; do not edit it by hand). The page
  re-hashes every document and refuses a mismatch. Keep its grading, its
  next-exercise rule and its agent-return classes equal to that lane's
  (`grade_parity.py --handoff H`, `practiceModel.test.ts`), its state in the
  page-lifetime store (`practiceStore.ts`) and labelled as disappearing on
  reload, and never persist approvals, attempts, defers or corrections
  without the owner's migration (`docs/plans/PRACTICE-STORAGE-DECISION-SHEET.md`).
- Practice checks: `practice_feed/walkthrough.py WORK --handoff H` (refuses
  altered fixtures before building; fails on any key press that leaves focus
  on the page body), `labels_check.py --approved TREE` (approved labels kept),
  `public_boundary.py WORK` (nothing private in a public-demo package).
