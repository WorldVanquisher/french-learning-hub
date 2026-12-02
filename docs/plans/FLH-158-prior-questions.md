# FLH-158 — "Have I asked this before?" (keyword mode)

Owner request (2026-12-02): after FLH-157, build the next item of that day's
feature draft: while writing a new question, look up the earlier records that
are close to it, with the learner's own words, where they come from, the
explanation now in force and the Concepts they were filed under.

## Owner and files

One implementation owner, in an isolated working copy.

- New: `internal/application/prior_questions.go`,
  `internal/transport/http/prior_questions.go`,
  `web/src/components/PriorQuestions.tsx`, `web/src/types/priorQuestions.ts`,
  and their tests.
- Changed: `internal/transport/http/handler.go` (field and registration),
  `cmd/server/main.go` (wiring), `web/src/api/client.ts`,
  `web/src/components/QuestionIntake.tsx`,
  `web/src/i18n/{en,zh-CN}/intake.ts`, `web/src/styles.css`,
  `web/src/demo/DemoBuild.test.ts` (one added, stricter check), user
  documentation, `docs/validation/R6-ROUTES.json` and generated counts.
- No migration, setting, dependency or provider. Contract and `AGENTS.md`
  changes are handed over as patches.

## Contract

`GET /prior-questions?q=<text>` (private workbench; never on the public demo
allowlist; behind the sign-in gate like every private read).

- `q` is required, valid UTF-8, at most 500 characters (encoded, that fits a
  proxy's default 8 kB request line); otherwise 400. A text
  with no searchable term answers 200 with empty `terms` and `results`.
- **Searched:** only the learner-authored `original_input` and
  `original_context` of `learning_entries`. Analyses, feedback, units and
  Concept names are not searched.
- **Terms:** the Knowledge Library tokenizer
  (`NormalizeConceptLexicalTokens`: decomposed, accents and case ignored, split
  at anything that is not a letter or digit, one-character tokens dropped).
  Chinese text is additionally split from adjacent Latin text. At most the
  first 32 distinct terms are used (`terms_truncated`).
- **Matching:** a term matches the start of a word, as in the library; a
  two-character term must equal a word. A Chinese term matches anywhere inside
  a run of Chinese text. Common French and English function and question words
  are *weak*: they match whole words only and never list a record by themselves,
  unless the query has no other term.
- **Order**, each key breaking ties of the one before: more distinct strong
  terms; more of them in the question itself (not only the context); more of
  them equal to a whole word; rarer terms (sum of 1 / records containing the
  term); more weak terms; newer record (higher ID). At most 10 results, with
  `total_matches` and `truncated`.
- **Each result:** record ID, creation time, original input and context
  unchanged; `interpretation` = the latest analysis with its latest feedback
  through `domain.ResolveEffective` (null when unanalyzed; `effective` null when
  rejected); `concepts` = the Concepts that units of the entry's CURRENT
  extraction hold CURRENT SAME membership in.
- Read-only: stores nothing (the query included) and calls no provider. No
  index; every request reads all records.

## Interface

The question form gets one button, "Have I asked this before?" /
"这个我问过吗". Nothing is looked up while typing. The question text only (not
the context field) is sent; beyond 500 characters the first 500 are sent and
the page says so. Results show the original text, record ID and time, the
explanation with whether a person corrected it, and the Concepts; no result is
stated. Editing the question marks shown results as belonging to the earlier
text.

## Not included

Semantic mode (it would send the query to the configured embedding service),
migrations or indexes, the public demo, storing queries, searching explanations,
stemming, synonyms or typo tolerance, Chinese word segmentation, opening a
Concept from a result.

## Acceptance checklist

| # | Check | Test |
|---|---|---|
| A1 | Over a fixed set of 10 records, `depuis` returns the records containing it with their Concept; `Dépuis`, `DEPUIS` and decomposed accents give the same result | `internal/transport/http/prior_questions_integration_test.go` |
| A2 | No match → empty list; the page says so | same; `web/src/components/PriorQuestions.test.tsx` |
| A3 | A lookup calls no provider (counting fakes: 0 calls) and the page requests only the new route | both |
| A4 | A corrected explanation is returned and shown as corrected; a rejected one is not shown | both |
| A5 | At most 10 results; the order above is stable; row counts of every table are unchanged | Go tests |
| A6 | The public demo refuses the route and its build contains neither the button nor the path | `prior_questions_integration_test.go`, `web/src/demo/DemoBuild.test.ts` |
| A7 | Behind `FLH_AUTH_MODE=session` the route needs a session | Go test |
| A8 | Time of one lookup over 2000 records is measured and recorded | evidence |

## Rollback

Revert the commits of this item. There is no stored data and no schema.
