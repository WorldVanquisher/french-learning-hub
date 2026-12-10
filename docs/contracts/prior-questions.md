# Earlier-question lookup (FLH-158)

Contract for "Have I asked this before?": the read-only keyword lookup over the learner's own earlier records.
The rules in `AGENTS.md` apply as well.

## Earlier-question lookup

- `GET /prior-questions?q=` is private and read-only: it stores nothing (the
  query included), calls no analyzer, extractor, suggester, embedding service or
  other provider, and is never on the public demo allowlist. Its service has
  read-only dependencies. It is behind the sign-in gate like every private read,
  and answers `Cache-Control: no-store`. The query is learner text: the server
  never logs it.
- It searches only `original_input` and `original_context` of
  `learning_entries`, with the Knowledge Library tokenizer after the lookup's
  own preparation of the text (Chinese split into pairs of adjacent characters,
  « œ » and « æ » written as two letters); the tokenizer itself, and so Library
  search, is unchanged. `q` is at most 500 characters, at most 32 distinct terms
  are used and at most 10 records are returned. Matching, the weak-word lists and
  the deterministic order are in `docs/ARCHITECTURE.md` §3.10; change them with
  their tests.
- Each result keeps the stored words unchanged. The interpretation is the
  latest analysis with its latest feedback through `domain.ResolveEffective`; a
  rejected one has no effective explanation, and a person's correction is shown
  as such. Concepts come from CURRENT SAME membership of units of the CURRENT
  extraction, never from the event log.
- The workbench looks up only on an explicit click, sends only the question
  text, and requests nothing else. The public demo build contains neither the
  control nor the path.
- A semantic mode, which would send the query to the configured embedding
  service, an index or a migration, and searching generated text are not part of
  this feature; each needs its own assignment.
