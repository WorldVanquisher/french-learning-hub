# R6-WB-014: review schedule — decision page (for the owner)

Status: **decision page only; nothing implemented.** Lane workbooks, run R6-20261122, base 9f09c6f.

## What exists (read from code, base tree)

- `internal/application/review_schedule.go` is a pure function: from an item's class
  (`recovery` / `review` / `new`), its completed-attempt times and the learner's zone it gives a due
  day on the ladder 1, 3, 7, 14 days, restarting after a miss, and names the rule it used.
- `review_today.go` (`ScheduleFor`) attaches three readable recommendations to each Review Today
  item (now / if completed / if missed). The web page shows them (`ReviewToday.tsx` `NextReview`).
- **The queue order does not use it.** Review Today is ordered by priority, oldest, source, key
  (AGENTS.md "Review Today"); nothing is hidden because it is "not due"; nothing is stored.
- AGENTS.md "Scope Discipline" excludes "Review scheduling or mastery systems" unless requested.

## Why the inputs are weak today

- Speaking: only the latest take has a time in the queue item; earlier takes count without one.
- Notebook: the "completed attempt" is the moment the record was saved, not a practice attempt;
  retry sessions keep answers in the page only (no attempt history is stored).
- No defer/undo exists, so "not today" cannot be expressed.

So a due-day order would be computed mostly from guesses until attempts are stored (practice
storage, `docs/plans/PRACTICE-STORAGE-DECISION-SHEET.md`, number 023 reserved).

## Question 1: use it for Review Today's order?

| Option | What changes | Pros | Cons |
| --- | --- | --- | --- |
| **A (recommended)** keep display-only | nothing | honest about weak inputs; no scheduling system; no migration | the learner sorts mentally |
| B order by due day inside each priority band | `review_today.go` sort key (derived, nothing stored) | small, reversible, testable | ordering by guessed times; is a step into "scheduling" the rules exclude |
| C hide items not due yet | queue filter | shorter list | a scheduler in effect; hides work the learner marked; needs defers and stored attempts to be fair |

Recommendation: **A** until stored attempts exist; revisit B together with practice storage.
Default if unanswered: A (no change).

## Question 2: `review_defers` (defer / undo) and its migration number

The table is already designed (append-only, an `undo` row cancels one `defer`, two triggers;
`docs/plans/PRACTICE-STORAGE-DECISION.md`). The owner reserved **023** for "practice storage or
`review_defers`".

| Option | Migration | Pros | Cons |
| --- | --- | --- | --- |
| (i) `review_defers` alone | `023_review_defers.sql` (1 table, 2 indexes, 1 trigger) | smallest useful step: "not today" + undo; Review Today and the learning week can honour it | practice storage then needs 024 |
| **(ii) (recommended if practice storage Option B is chosen)** the whole practice state | `023_practice_state.sql` (4 tables incl. `review_defers`) | one migration, one rollback boundary, matches the existing sheet | larger review; needs the extraction lane's agreement for its JSONL part |
| (iii) neither | none | no change | "defer" and "undo" stay page-only (lost on reload) |

Recommendation: decide practice storage first; if yes → (ii); if no but defer is wanted → (i).
Default if unanswered: (iii); no file is written and no number is used by this lane.

## Whatever is chosen

- A defer is not a score, mastery, judgment or Concept decision; it is the learner's own "not today".
- Never in the public demo (tables empty in artifacts, routes not allowlisted).
- The migration gate (R6-WB-003) applies to the new migration like any other: populated daily
  databases need a recorded backup first.
