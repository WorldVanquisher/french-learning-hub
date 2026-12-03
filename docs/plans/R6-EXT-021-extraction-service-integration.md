# R6-EXT-021: should the Go app call the extraction service? (decision page)

Owner of this note: the extraction lane, R6-20261122. Status on base `9f09c6fc`:
`tools/extraction/SERVICE.md` says "the Go app does not call this service yet". No code calls it.

## What exists

- **The service.** `flh_extraction_service_v1` (`tools/extraction/flh_extraction/service.py`) is a
  PROTOTYPE: stateless, rules only, standard-library Python, loopback. Its routes are `POST /v1/review`,
  `/v1/feed` and `/v1/import-preview`. The contract is stable (routes, envelope, result codes,
  bounds, deployment ID); its own feed and review fields are experimental (SERVICE.md §7a).
- **The workbench practice prototype** (`web/src/prototype/`, Workbooks-owned) reads a **generated
  module** built from a sealed extraction handoff (`build_fixture.py --handoff H`). The module carries
  feed, units and grading fixtures, the page re-hashes it, and the grading parity is checked by
  `grade_parity.py` and `practiceModel.test.ts`.
- **The units prototype** (`flh_learning_units_v1`, `tools/extraction/UNITS.md`) has no Go consumer.
  R6-EXT-022 adds a read-only Go parser with no route.
- **FLH's real extraction** is the provider extractor (`EXTRACTOR_PROVIDER`, `knowledge_extraction_v2`)
  writing KnowledgeUnits to SQLite. It is unrelated to the service above.

## Options

| | A. Do not integrate now | B. Integrate the practice feed, read-only | C. Integrate units into the knowledge model |
|---|---|---|---|
| What | keep the generated, sealed module; refresh it with one command (R6-EXT-023) | `PRACTICE_SERVICE_URL` (default disabled) and one Go client for `POST /v1/feed`, exposed as `GET /practice/feed?source=…` to `web/src/prototype` in place of the generated module | map approved `flh_learning_units_v1` claims to KnowledgeUnits/Concepts |
| View / endpoint | Practice prototype, unchanged | Practice prototype; one new GET route; no write route; the learner's decisions and attempts stay page-only (AGENTS.md practice rules) | Concept Review, Knowledge Library; new import route and migration |
| Owners needed | none (extraction generator + Workbooks adopts the regenerated file) | owner approval; Release (config, Compose, readiness), Workbooks (page), extraction (client contract test) | owner + migration number + Workbooks + annotation semantics review |
| Cost of doing it | ~0 | a new runtime dependency (one more container), its outage path (the page must show "practice service unavailable", never fall back) and an end-to-end test | high: a second evidence source for Concepts, which risks mixing authored or rule claims with human SAME truth |
| Cost of not doing it | practice stays fixture-based: no learner data reaches it; every rules change needs a handoff → regenerate → adopt cycle; the grading logic lives twice (Python + `practiceModel.ts`, held equal by parity tests) | — | units stay a research artifact |
| Risk | stale fixture (mitigated by the hash check and R6-EXT-023's `--check`) | scope creep into a second backend; the service's experimental fields leaking into UI code | breaks the M11-C dataset assumptions |

## Recommendation

**A now, B as a later, separately approved step; not C.**
- AGENTS.md's current priority is a reliable daily baseline, and the service is still a prototype
  without a learner study (EXTRACTION-20261121 §7).
- R6-EXT-022 (contract parser + fixtures, no route) and R6-EXT-023 (one-command regeneration +
  hash check) lower the cost of A and prepare B without changing any route.
- **Trigger for B:** the owner wants practice on their own questions, not fixtures. Then B is one Go
  client package (owned like `internal/llm`), one GET route, one config switch (default disabled,
  no fallback) and a Workbooks page change, as one owner-approved task.
