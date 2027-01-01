# F38B-001 / F38B-004: word forms of the starter course, before and after the word-form rules

Measured by `TestStarterCourseCoverage` in `internal/dictionary/starter_coverage_test.go`:

```
go test ./internal/dictionary -run TestStarterCourseCoverage -v -count=1
```

## What is measured

- **Forms:** every distinct word a learner can click in the starter course
  (`internal/starter/pack/starter_course_v1.json`): the Reading paragraphs and the Listening
  lines of all 15 days, split the way `web/src/components/wordAt.ts` splits a click, normalized
  as the server normalizes a query, keeping those with a letter. **806 forms.**
- **Dictionary:** `internal/dictionary/testdata/starter_lemmas.jsonl`, **607 entries written by
  hand for this test**: base words (infinitives, masculine singular) and function words, with
  short English meanings; no real dictionary data. It holds the base word of nearly every
  starter form, so what the plain lookup misses is mostly a matter of form, not of a missing
  word. A real dictionary file is larger and may also list some inflected forms; these numbers
  are about this test file only.
- **Gold:** `internal/dictionary/testdata/starter_forms_gold.tsv`, written by hand: for each of
  the 311 forms the plain lookup does not find, its category and the base word(s) a learner
  should be shown. The test fails when a form has no row, or a row names a form that is not in
  the course.
- **Columns:** "something shown": the lookup shows at least one entry; "expected base word
  shown": a gold base word is among those shown; "several base words": more than one is shown
  (the learner chooses); "only other words": something is shown and no gold base word.

## Before (F38B-001: exact, accent-folded, after-elision lookup only)

Plain lookup: 495 of 806 forms found (exact 448, accent_folded 1, after_elision 46);
311 not found.

| category | forms | something shown | expected base word shown | several base words | only other words |
| --- | --- | --- | --- | --- | --- |
| plural | 90 | 0 | 0 | 0 | 0 |
| feminine | 12 | 0 | 0 | 0 | 0 |
| feminine_plural | 6 | 0 | 0 | 0 | 0 |
| verb_er | 67 | 0 | 0 | 0 | 0 |
| verb_ir | 1 | 0 | 0 | 0 | 0 |
| verb_re | 3 | 0 | 0 | 0 | 0 |
| verb_irregular | 73 | 0 | 0 | 0 | 0 |
| elision | 22 | 0 | 0 | 0 | 0 |
| hyphen | 13 | 0 | 0 | 0 | 0 |
| proper_name | 15 | 0 | 0 | 0 | 0 |
| other | 9 | 0 | 0 | 0 | 0 |
| all | 311 | 0 | 0 | 0 | 0 |

`elision` counts forms such as `j'ai` and `d'heures`, where the word after the apostrophe is
itself inflected; `l'immeuble` and the 45 others like it were already found by the plain lookup.
`hyphen` counts `avez-vous`, `excusez-moi`, `mois-ci` and the like. `other`: `1er`, `go`, `h`,
`mme`, `parce`, `quarante-cinq`, `soixante-six`, `sus`, `nouvel`.

## After (F38B-004: with the word-form rules of F38B-002)

The plain lookup still finds the same 495 forms with the same answers. For the 311 others:

| category | forms | something shown | expected base word shown | several base words | only other words |
| --- | --- | --- | --- | --- | --- |
| plural | 90 | 90 | 90 | 2 | 0 |
| feminine | 12 | 12 | 12 | 0 | 0 |
| feminine_plural | 6 | 6 | 6 | 0 | 0 |
| verb_er | 67 | 67 | 67 | 4 | 0 |
| verb_ir | 1 | 1 | 1 | 0 | 0 |
| verb_re | 3 | 3 | 3 | 0 | 0 |
| verb_irregular | 73 | 73 | 73 | 1 | 0 |
| elision | 22 | 22 | 22 | 1 | 0 |
| hyphen | 13 | 13 | 13 | 1 | 0 |
| proper_name | 15 | 0 | 0 | 0 | 0 |
| other | 9 | 1 | 1 | 0 | 0 |
| all | 311 | 288 | 288 | 9 | 0 |

- Forms with something shown: 495 + 288 = 783 of 806 (before: 495).
- The 9 with several base words, all shown with their rules: `donne` (don, donner),
  `données` (donnée, donner), `essaies` (essai, essayer), `m'appelle` (appel, appeler),
  `passe` (pas, passer), `places` (place, placer), `puis-je` (puis, pouvoir), `suis` (être,
  suivre), `verse` (vers, verser).
- 7 forms the plain lookup finds also get a "may also be a form of" line from the irregular
  table: `a` (à; avoir), `allée` (aller), `d'été` (être), `devant` (devoir), `offre`
  (offrir), `permis` (permettre), `puis` (pouvoir).
- Not covered: the 15 names, and 8 of the 9 `other` forms (`nouvel` is found by the irregular
  adjective table).

## Limits

- The rules, the test dictionary and the gold file were written by the same author in the same
  task, after reading the course, so 288/288 is a measurement of these rules on this course and
  this file, not an estimate for other text. `internal/dictionary/forms_test.go` also checks
  forms that are not in the course (`journaux`, `heureuse`, `mangeons`, `commençons`,
  `appellerons`, `finissaient`, `vendrai`, `veulent`, `va-t-il`…).
- The rules do not read the sentence: `passe` is shown both as a form of `passer` and as a
  feminine of `pas`, because both are spelling-possible and both are in the file.
- An exact entry always wins: if a real dictionary lists `est` (east), the lookup shows that
  entry and the irregular table adds `être` only as "may also be".
