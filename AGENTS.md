## Project Overview

This repository contains a personal French-learning knowledge service and an
engineering portfolio project. It preserves learner-authored records, produces
versioned interpretations and extraction evidence, and supports auditable human
organization of KnowledgeUnits into durable KnowledgeConcepts.

The current priority is a usable, reproducibly released service: complete daily
workflows, backend correctness, maintainable UI, deployment and recovery.
Preserve existing data and research capabilities. Model training and new
retrieval experiments are deferred until the operational baseline is reliable.
Prefer simple, testable implementations over speculative platform architecture.

## Current Stage

The application is a single Go HTTP service backed by SQLite, built up in
incremental milestones. Implemented so far:

* Persistence of learning entries (original input + context), with validation,
  timestamps, and a create/get/list workflow. Active `Entry` domain and wire
  models contain only learner-authored source data, IDs, and timestamps; the
  nullable `category`/`explanation`/`confidence` columns from migration 001 are
  retained only as ignored physical schema for historical database compatibility.
* Validated, versioned AI-generated metadata (analyses) stored separately from
  the original entry, produced by a pluggable `Analyzer`. Two implementations
  exist: a local deterministic rule-based analyzer (the default, no cost) — an
  explainable, uncertainty-aware named rule engine that reports matched rules,
  a heuristic confidence score, and an advisory `NeedsAI` signal (which never
  triggers an API call) — and opt-in Anthropic- or OpenAI-backed analyzers
  selected by `AI_PROVIDER` (R6: `anthropic`, sharing one strict decoder). Provenance is stored in the existing `analyzer` field, versioned
  per implementation (e.g. `rule-based:v2:fr_l2_taxonomy_v1`,
  `openai:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1`,
  `anthropic:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1`). Persisted categories use the shared
  `fr_l2_taxonomy_v1` domain taxonomy; the database never stores
  provider-specific category systems.
* Immutable human feedback and corrections attached to analyses.
* Read-only projections derived on demand from the stored records: the effective
  interpretation of a single analysis, and a cross-entry **learning inventory**
  (latest analysis + latest feedback per entry) with filtering, cursor
  pagination, an aggregate summary, and a JSONL export. These add no table or
  migration, mutate nothing, and make no AI call.
* A **structured learning capture import** (`POST /captures`, `GET
  /captures/{capture_id}`) that ingests a versioned `learning_capture_v1`
  document — a French discussion the user already had elsewhere — as a normal
  entry plus an optional version-1 analysis, in one atomic transaction. It is
  **not a chatbot** and makes **no AI call**: no model is contacted, no
  conversation is scraped, and only the structured fields are ingested. Imports
  are idempotent by a client-supplied `capture_id` (decided by a content
  fingerprint over the receipt table `learning_captures`); a differing
  resubmission conflicts rather than overwriting. Imported analyses reuse the
  shared taxonomy, the existing analysis validation, and server-constructed
  `imported:<source>:learning_capture_v1` provenance, and flow through the
  feedback, effective-resolution, and inventory features unchanged.
* A thin **capture CLI** (`cmd/capture`, backed by `internal/captureclient`)
  that reads a prepared `learning_capture_v1` document from a file or stdin and
  posts it, unchanged, to the backend's `POST /captures` endpoint over HTTP. It
  is a transport client only — **not a chatbot, analyzer, or importer that
  rewrites data**: it contacts no model, duplicates no server-side domain
  validation, and never modifies the payload. The backend URL resolves as `-url`
  flag → `FRENCH_HUB_URL` → `http://localhost:8080`. It handles the existing
  server outcomes (201 new, 200 idempotent replay as success, 409 conflict,
  400/422 validation, 500) and never leaks learning content or credentials into
  errors. `-batch FILE...` sends at most 100 files one request each in byte-wise
  path order (`internal/captureclient/batch.go`) and reports created / replayed /
  conflict / invalid / unconfirmed / not_attempted per file; `-batch -preview`
  makes no HTTP request. No automatic retry: a rerun of the same files lets the
  server receipt settle unconfirmed files. No new route, schema or migration.
* **Knowledge extraction** (`POST /entries/{id}/extractions`, `GET
  /entries/{id}/extractions`, `GET /extractions/{id}`, plus admission endpoints
  under `/knowledge-units/{id}`) that turns one interaction into zero or more
  durable, atomic **knowledge units**. The extraction source combines BOTH the
  immutable entry and its current effective interpretation (reusing the
  effective-analysis rules); zero units is a valid result. Extraction is
  **explicit only** — never automatic — and eligible only when the current
  analysis resolves to `unreviewed`, `accepted`, or `corrected` (`unanalyzed` and
  `rejected` are not eligible). Each run is an immutable, per-entry versioned
  `KnowledgeExtraction` recording the exact analysis/feedback provenance
  (rejected before persistence if that provenance is inconsistent — a source
  analysis from another entry or feedback from another analysis); later
  analyses/feedback never mutate it. There is no `stale` flag and no staleness
  feature yet — the provenance is merely sufficient to derive staleness later.
  Kinds use a dedicated `fr_l2_knowledge_v1` vocabulary, separate from the
  interaction taxonomy. The extractors are opt-in provider ones (`openai`,
  `anthropic`) selected by `EXTRACTOR_PROVIDER` (default `disabled`; independent
  of `AI_PROVIDER`; no rule-based extractor, no silent fallback — disabled
  returns `503`); provenance is `<provider>:<model>:knowledge_extraction_v2`. A fixed, conservative
  `knowledge_admission_v1` ruleset recommends `active`/`suppressed`/`needs_review`
  per unit (exact duplicate = same kind + normalized canonical → suppressed, not
  deleted; low confidence → needs_review; no embeddings or semantic similarity).
  Humans append immutable admission overrides that win over the machine
  recommendation. Extraction, units, and recommendations persist atomically
  (migration 005); public errors never leak keys, headers, provider bodies, or
  original content.
* **Knowledge concept resolution** (`/concepts`, `/concepts/{id}`,
  `/concepts/{id}/preferred-unit`, `/knowledge-units/{id}/concept-resolution`,
  `/knowledge-units/{id}/concept-links/same`,
  `/knowledge-units/{id}/concept-membership`,
  `/knowledge-units/{id}/concept-links/relation`, `/reviewable-units`,
  `/entries/{id}/current-extraction`) that introduces the durable learning
  identity. A **`KnowledgeUnit` is now immutable extraction evidence/candidate**
  (never deleted or rewritten); the **`KnowledgeConcept` is the durable identity**
  future review/mastery/scheduling attaches to (never a raw unit). Concept
  identity is an explicit versioned schema `fr_l2_concept_identity_v1` (`target`,
  `pedagogical_intent`, `scope`, extensible `identity_features`), compared by a
  deterministic canonical-JSON `signature`; canonical unit text is retrieval
  evidence, not identity. The v1 resolver is **conservative and deterministic**:
  automatic SAME only on an exact single signature match, `no_match` when none,
  `ambiguous` (reviewable, never force-merged) when many — **no embeddings,
  vectors, transformers, LLM fuzzy matching, semantic similarity, or learned
  P(SAME), and no automatic broader/narrower inference** (all deferred until real
  human resolution labels exist). Membership (`same`), relations
  (`broader`/`narrower`/`related`, which are **not** membership and carry no
  support), and preferred representation (explicit, must be a SAME member, never
  auto-set by accepting SAME) are independent decisions.
  **Milestone 10.5.1 (correctness patch, migration `007`)** sharpened the model:
  resolution history is a strictly **append-only event log** (a replacement is a
  *new* row with a `supersedes_link_id` back-pointer; no row is ever mutated to
  `superseded`). Each unit's single **current** SAME membership lives in a small
  mutable projection `unit_concept_memberships` (`unit_id` PK) — the current
  authority, separate from the immutable history. A human can **correct** a wrong
  SAME with `PUT /knowledge-units/{id}/concept-membership` (`ReassignSame`), moving
  the membership to another concept even when one already exists, superseding any
  prior automatic or human decision without deleting history and atomically
  clearing a now-invalid `preferred_unit_id`. **Concept support is derived at read
  time, never persisted**: computed live from current successful extraction +
  effective `active` admission + current SAME membership, so a newer extraction,
  an admission override, or a reassignment changes it immediately with no recompute
  call. Persisted `lifecycle_state` (`normal`/`retired`) is separate from derived
  support (`supported`/`orphaned`); the **effective** state is retired-wins, else
  supported→`active`, else `orphaned` (orphaned is never deleted and recovers if
  support returns). Concept **identity is not released by orphaning**: durable
  uniqueness is `(identity_schema_version, signature)` across non-retired concepts,
  so an unsupported concept still owns its signature. Create-concept + seed SAME is
  **atomic** in one repository transaction. Current extraction defaults to latest
  successful (a zero-unit success is still current; a failed run can't displace it)
  with an explicit human rollback row. Migration `006` adds `knowledge_concepts`,
  `unit_concept_links`, `entry_current_extractions`; migration `007` adds
  `unit_concept_memberships` + `supersedes_link_id`, replaces `state` with
  `lifecycle_state`, and switches the unique index to durable identity. No ML
  tables.

Inspect the repository before proposing changes; do not assume planned
directories, frameworks, services, or database schemas exist until confirmed.

M10.6:

- `web/` is a human annotation/data-collection UI, not a consumer product UI.
- `unit_concept_memberships` is the sole authority for CURRENT SAME.
- `unit_concept_links` is historical append-only resolution evidence, not current
  authority.
- Unit-level `INVALID` is stored in `unit_resolution_judgments`.
- `RejectSame` is a separate membership-level correction.
- `DISTINCT` is an explicit non-SAME identity pair stored in
  `unit_concept_distinctions`.
- `BROADER` / `NARROWER` / `RELATED` are non-membership relations.
- At M10.6, no ML resolver or dataset exporter existed. Dataset export was
  subsequently introduced in M11-C; no learned resolver is implemented.

M10.7:

- The annotation UI reads the existing `GET /concepts` catalog and performs
  deterministic client-side token search over durable Concept identity fields.
- Exact-signature resolver matches and generic catalog discovery are separate
  candidate sources. Showing, searching, selecting, or skipping a candidate has no
  annotation authority; only an explicit human action records a label.
- Discovery excludes retired concepts, keeps orphaned concepts discoverable, and
  deduplicates exact matches by Concept ID.
- Search normalization is retrieval-only and never changes Concept identity,
  signatures, stored data, SAME semantics, or current membership.
- No backend search endpoint, schema change, embedding, vector search, semantic
  similarity model, or automatic candidate label was added.

M11-A through M11-D:

- M11-A is the read-only effective annotation authority; M11-B exposes it through
  the Inspector API/UI, and neither creates annotation authority.
- M11-C exposes the versioned, current-extraction-only
  `concept_annotation_dataset_v1` JSON/NDJSON dataset. It consumes M11-A and does
  not reconstruct annotation semantics from history.
- M11-D exposes the read-only `concept_annotation_quality_report_v1` at
  `GET /annotation-dataset/v1/quality`. It consumes M11-C only, reports structural
  errors, human-supervision inventory, sorted provenance distributions, and
  grouping/leakage risk. Warnings do not invalidate the report.
- These milestones do not declare universal training eligibility, create splits,
  compute retrieval metrics, train models, or implement retrieval.

M12-A:

- `GET /retrieval-evaluation/v1` exposes the read-only
  `concept_retrieval_evaluation_v1` report under policy
  `concept_retrieval_eval_policy_v1`.
- M11-C CURRENT human SAME is the only positive retrieval truth; automatic SAME
  is excluded, and NEW CONCEPT `seed_unit_same` is excluded as temporal leakage.
- M11-D validity gates evaluation. Invalid Dataset v1 state produces a blocked
  HTTP `200` report with null metrics and no samples; warnings do not block.
- The current candidate universe excludes retired Concepts but includes normal
  supported and orphaned Concepts. Historical catalog reconstruction is deferred.
- `exact_signature_retriever_v1` is a deterministic retrieval-only baseline. It
  records no annotation and intentionally has no lexical/fuzzy/BM25/embedding/ML
  behavior. Metrics are Recall@1/3/5 and MRR; zero samples produce null metrics.

M12-B:

- `weighted_lexical_retriever_v1` is selectable through the same read-only
  evaluation endpoint; no query parameter still defaults to
  `exact_signature_retriever_v1`.
- Application-owned `ConceptRetrieverRegistry` selection keeps algorithm
  construction out of HTTP. Unknown retriever names return HTTP `400` rather
  than falling back.
- `concept_lexical_normalization_v1` lowercases Unicode, canonically decomposes
  text, removes combining marks, creates token boundaries at punctuation and
  separators, and discards one-rune tokens. It has no stop-word list, stemming,
  lemmatization, IDF, BM25, embeddings, fuzzy matching, ML, or provider call.
- The retriever deduplicates tokens within each weighted field, computes
  weighted cosine similarity, returns only positive-overlap Concepts, and sorts
  by score descending then Concept ID ascending. Stable JSON evidence lists
  unique sorted matched tokens and creates no annotation authority.
- Exact and lexical evaluations reuse `concept_retrieval_eval_policy_v1`; their
  validity, universe, eligibility, exclusions, sample Units, targets, and max K
  must remain identical. Only retrieval output, ranks, metrics, and retriever
  name may differ.

M12-C:

- `bm25_retriever_v1` is the deterministic corpus-aware lexical baseline. It is
  registered beside exact and weighted cosine through the existing
  `ConceptRetrieverRegistry`; the default remains `exact_signature_retriever_v1`.
- BM25 reuses `concept_lexical_normalization_v1` but preserves raw term frequency.
  Explicit field weights produce weighted query/document term frequencies and
  weighted document length; per-call in-memory corpus statistics provide document
  frequency, positive Robertson/Sparck Jones IDF, and average document length.
- Version 1 fixes `k1=1.2` and `b=0.75` without label-driven tuning. It applies
  term-frequency saturation and document-length normalization, returns positive
  finite scores only, sorts by score descending then Concept ID ascending, and
  emits stable JSON evidence with sorted matched tokens and term contributions.
- Exact, weighted cosine, and BM25 evaluations share the same M11-D gate, M11-C
  human-SAME truth, exclusions, current non-retired universe, samples, targets,
  max K, and metrics. BM25 ranking is retrieval evidence only and creates no
  annotation or resolution authority.
- M12-C adds no persistence, migration, index, SQLite FTS, cache, embedding,
  model inference, provider call, parameter learning, or frontend behavior.

M12-D:

- `embedding_retriever_v1` is the optional semantic retrieval baseline behind the
  unchanged `ConceptRetriever` contract. The application-owned batch
  `EmbeddingProvider` converts text to vectors but owns no repository, annotation,
  evaluation, or resolution policy.
- `concept_embedding_text_v1` deterministically serializes Unit query evidence and
  Concept semantic fields with sorted identity features. It excludes IDs,
  signatures, lifecycle/support state, human labels/reasons, target ranks, hits,
  and metrics.
- The retriever validates non-empty, equal-dimensional finite vectors, uses cosine
  similarity, omits zero-norm and non-positive results, sorts score descending then
  Concept ID ascending, and emits stable evidence without raw vectors or human
  truth. Provider failures never fall back and map to secret-safe HTTP errors.
- Embedding configuration is independent of analyzer and extractor configuration.
  The default is disabled and leaves the semantic retriever unregistered; when an
  HTTP provider is configured, production exposes all four retrievers while exact
  signature remains the default.
- Exact, weighted lexical, BM25, and semantic evaluation share the same M11-D gate,
  M11-C human-SAME truth, exclusions, candidate universe, samples, targets, max K,
  and metrics. Semantic ranking is retrieval evidence only and creates no
  annotation or Concept-resolution authority.
- M12-D adds no persistence, vector index/cache/database, hybrid or neural
  reranking, learned threshold/classifier, training, model weights, local runtime,
  GPU detection, or NAS inference requirement.

M13-A0:

- `GET /retrieval-comparison/v1` exposes the compact, read-only
  `concept_retrieval_comparison_v1` report. It compares exact, weighted lexical,
  BM25, and embedding top-level Recall@1/3/5 and MRR in that fixed order.
- `ConceptRetrievalComparisonService` consumes the existing M12 evaluation
  capability only. It does not own repositories, ground truth, exclusions,
  candidate-universe construction, ranking, or metric calculation.
- All evaluated rows must agree on the M12 schema/policy/state, dataset validity,
  candidate universe, complete sample inventory and exclusions, and ordered sample
  identities/targets/provenance. A mismatch fails explicitly rather than mixing
  populations.
- An unregistered optional `embedding_retriever_v1` is represented by an explicit
  `unavailable` row with null metrics. A configured embedding provider is evaluated
  normally; provider failures propagate without fallback.
- M11-D-invalid data retains the existing successful `blocked_invalid_dataset`
  behavior. The existing evaluation quality gate prevents retriever calls;
  warnings remain non-blocking.
- M13-A0 adds no retriever, persistence, migration, cache, hybrid retrieval,
  fusion, reranking, statistical analysis, chart, frontend, annotation authority,
  or Concept-resolution behavior.

M13-A1:

- The annotation workbench has a third, read-only **Experiment Dashboard** beside
  Concept Review and Annotation Inspector.
- It consumes only the existing M11-D `GET /annotation-dataset/v1/quality` and
  M13-A0 `GET /retrieval-comparison/v1` reports. The browser does not recompute
  validity, evaluation population, Recall@K, or MRR.
- Retrieval rows retain backend order and exact identifiers. Null metrics remain
  distinct from measured zero, and `unavailable` / `blocked_invalid_dataset`
  states stay explicit.
- The dashboard creates no annotation or resolution authority, triggers no
  retriever/provider configuration, and adds no backend experiment logic,
  persistence, routing framework, chart library, or frontend state framework.

v1.0 Entry ownership cleanup:

- `Entry` is the learner-authored source record only: ID, original input/context,
  and timestamps. It has no active AI metadata fields.
- Versioned `Analysis` is the sole active machine-interpretation authority;
  Feedback, Effective Analysis, and Inventory retain their existing ownership.
- Migration 001 remains unchanged. Its nullable Entry metadata columns are legacy
  physical storage kept only for historical-schema compatibility; normal Entry
  repository reads/writes and Entry HTTP responses ignore them.
- Do not add a replacement Entry metadata path, synthesize Analysis values into
  Entry responses, migrate legacy column values, or rewrite migration history.

v1.0 release verification:

- `docs/QUICKSTART.md` is the maintained first-run path and must remain truthful
  about default-disabled extraction/embedding capabilities and fresh-database
  limits.
- Root `make verify` is the non-mutating release check: Go formatting, tests,
  vet, server/capture builds, and frontend typecheck/tests/production build. It
  expects `web/node_modules` to have been installed separately with `npm ci`.
- Toolchains are pinned, and every worker host uses them (R6-REL-012/013): Go is
  the `go` line of `go.mod` (run with `GOTOOLCHAIN=go<that version>` when the
  host's `go` differs; a newer host Go is not a substitute), Node is `.nvmrc`
  (`web/package.json` `engines` admits only that 22.x line). Record the versions
  used in task evidence; do not run checks on another version and report them.
- CI fails on paths that differ only by case (`scripts/ci/case_collisions.py`;
  the allowlist holds the two known pairs until they are renamed) and on any
  tracked `*.pyc` or `__pycache__` path. Python commands use `-B`.

v1.0 personal-use release packaging:

- `Dockerfile` and `compose.yaml` build one image containing the Go server and the
  built workbench. The build context is an allowlist `.dockerignore`; base images
  are pinned by digest; builds use `npm ci` and verified Go modules. Images
  contain no `.env`, credentials, or databases.
- `cmd/server -web-dir <dir>` serves the workbench at `/` and `/assets/`, the API
  under `/api` with the prefix stripped, and every root API route unchanged.
  Without the flag the server is API-only. There is no SPA fallback.
- `/healthz` is liveness only; `/readyz` is bounded SQLite readiness: ping plus a
  write probe that writes nothing (`DELETE … WHERE 0` inside `BEGIN IMMEDIATE`/
  `ROLLBACK`); a read-only
  database is `503 not_ready` with `reason: storage_read_only` (public demo:
  ping only). Every 5xx logs one `request failed:` line (route pattern, status,
  `X-Request-Id`; never content).
- Compose binds `127.0.0.1` only, fixes container `PORT`/`DB_PATH`, forwards only
  listed provider variables with existing defaults, and mounts `FLH_DATA_DIR`
  (default `data/release`). `docs/RELEASE.md` owns start/stop, backup/restore,
  and migration-rollback limits.
- `bash scripts/release/smoke.sh WORK_DIR` is the local release smoke. It uses
  image `flh-smoke:<id>`, project `flh-smoke-<id>`, free loopback ports and its
  own data directory. Inherited Compose variables are removed and providers are
  disabled. It never builds, starts or removes the daily project or
  `french-learning-hub:local`, and it always tears down.
- `python3 -I scripts/release/upgrade_021/rehearse.py WORK_DIR` rehearses
  020 → 021 and its rollback on disposable copies only (RELEASE.md).
- `scripts/release/disk_preflight.sh` runs before the smoke and the packaged
  browser check: exit 3 (BLOCKED) when the work directory, `TMPDIR` or Docker's
  root lacks room. It writes only its own probe file and never cleans others'.
- `python3 -I scripts/release/restore_write_check.py DATA_DIR [--uid N --gid N]`
  runs after a restore and before the service starts (RELEASE.md Restore and
  independent backup check, `flh-daily.sh restore`): `/readyz` passes on an
  `app.db` the service may not write, while the first write fails. It writes
  only inside a rolled-back transaction; run as another user it judges mode
  bits and skips that probe.
- Publishable metadata (commit messages, PR bodies, squash messages) carries no
  Claude/Anthropic co-author trailer or identity and no private `claude.ai` link;
  check it with `scripts/release/publish_metadata_check.py`.

R6 release lane (opt-in sign-in, route inventory, release checks):

- `FLH_AUTH_MODE=off` (default) leaves `Routes()` unchanged. `session` (opt-in; adopted by
  recommendation, owner confirmation pending: `docs/validation/R6-AUTH-DECISION.md`) gates every API
  route at the root and under `/api` before any handler: anonymous only `/healthz`, `/readyz`,
  `GET`/`POST /auth/login`; password from `FLH_AUTH_PASSWORD_FILE` (0600), CLI `Authorization: Bearer`
  from `FLH_AUTH_TOKEN_FILE`; in-memory sessions, HttpOnly + SameSite=Strict cookie. Failed sign-ins
  are limited per client (`X-Forwarded-For` only from `FLH_AUTH_TRUSTED_PROXIES`); never make the
  limit global again. Compose forwards `FLH_AUTH_*`; `compose.auth.yaml` mounts the secrets directory
  read-only and `flh-daily.sh` layers it only in session mode. The public demo never wires it. It is
  single-learner access control, not accounts: do not build pilot accounts or invitations on it unasked.
- `docs/validation/R6-ROUTES.json` is generated (`go run ./scripts/release/routeinventory -o …`) and
  drift-tested; regenerate it with every route change. `pilot_check.py` and
  `scripts/release/anonymous_probe.py` read it.
- Test counts in documents are generated (`scripts/release/suite_counts.py`, committed
  `docs/validation/R6-PYTHON-SUITES.json`); never hand-write a count. Before a release,
  `suite_counts.py check … --fresh` must say OK.
- `flh-daily.sh up` stops the service and takes a verified backup before an image would apply pending
  migrations, then records it in `app.db.migrate-backup.json` for the migration gate; keep that path
  when changing `up`.
- `CLAUDE.md` is the one line `@AGENTS.md` (not a symlink); put rules here, not there.

FLH-023 extraction selection mode:

- GET/PUT/DELETE `/entries/{id}/current-extraction` retain `entry_id` and nullable
  `current_extraction_id`, adding `selection_mode` (`automatic`/`pinned`).
- PUT is a persistent pin, including a pin to latest. DELETE atomically removes
  only the mutable selection row and resumes latest-successful selection;
  repeated clear is 200 for an existing entry, unknown entry is 404. No successful
  extraction means automatic with null ID. No migration or label/history rewrite.
- Derived support/reviewability follow existing selection authority; the browser
  boundary covers DELETE on root and workbench-prefixed routes.

FLH-029 annotation idempotency:

- Optional database-global UUID `Idempotency-Key` applies only to DISTINCT and
  BROADER/NARROWER/RELATED POSTs. Migration 009 stores committed receipts atomically
  with events. Equivalent replay returns the original historical result; conflicting
  payload/action returns 409. Unkeyed behavior is preserved.
- `GET /annotation-operations/{id}` returns committed attribution, not current
  authority. 404 is unknown, never canceled or safe to duplicate with a new key.
- Concept Review persists minimal versioned unresolved identity before sending,
  offers explicit same-key/payload retry, and refreshes current authority separately.
  No automatic write retries. Browser storage failure must be reported honestly.
- Exact contract: `docs/plans/FLH-029-annotation-idempotency.md`.

FLH-034 Knowledge Library:

- Read-only GET `/knowledge-library/concepts` (search/browse),
  `/knowledge-library/concepts/{id}`, `/knowledge-library/units/{id}/source`.
  The service holds read interfaces only and makes no provider call.
- Search is deterministic keyword prefix matching over Concept identity and
  CURRENT SAME member wording (`concept_lexical_normalization_v1`), bounded
  (default 20, max 50). It is not an experiment retriever and adds no semantic
  retrieval. Membership is not support: members from a historical extraction or
  with suppressed admission match and are labelled as member-wording matches;
  former members never match under the Concept they left.
- Support, membership and relations come from existing authority (derived
  support, membership projection, M11-A). Historical, INVALID, reassigned or
  non-current-extraction units are never presented as current support.
- Demo fixture: `scripts/demo/flh034/` (isolated directory, local stub
  extractor); contract: `docs/plans/FLH-034-knowledge-library.md`.

FLH-036 listener and demo processes:

- Optional `LISTEN_HOST` (IP literal only) makes the server listen on
  `LISTEN_HOST:PORT`. Empty or unset keeps `":" + PORT` (all interfaces), so
  Compose and the default behaviour are unchanged.
- The FLH-034 demo binds `127.0.0.1` and refuses occupied ports before any
  launch or seed. It signals only processes whose PID, start time and command
  line match its records (`proc_guard.py`; Linux or macOS). Any failure stops
  its own children and exits non-zero. Contract:
  `docs/plans/FLH-036-knowledge-demo.md`.

FLH-040 persistent semantic search (owner-authorized for that milestone only):

- Optional `SEMANTIC_SEARCH=qdrant` (default `disabled`) adds
  GET `/knowledge-library/semantic-search`. SQLite stays the authority; one
  Qdrant instance is a disposable, rebuildable index. Search re-reads every hit
  against SQLite, drops missing/stale/foreign hits without substitution, never
  writes, and never falls back to keyword search.
- Migration 010 caches document vectors keyed by content hash, representation,
  the explicit `EMBEDDING_MODEL_ID` and `EMBEDDING_DIMENSIONS`; collections are
  per (representation, model, dimensions). Indexing happens only through the
  `semantic-index` CLI (build/sync/rebuild/status): bounded sequential batches,
  context cancellation, no network call inside a SQLite transaction, `complete`
  only after re-validation by the owning run. No cross-store atomicity is claimed.
- Fake-vector tests prove mechanics, not semantic quality. Further retrieval
  experiments, hybrid ranking, RAG, training and automatic SAME remain deferred.
  Contract: `docs/ARCHITECTURE.md` §9.3 and `docs/SEMANTIC_SEARCH.md`.

FLH-042 semantic index run consistency:

- Runs are serialized by a SQLite lease (busy unless expired or `-takeover`).
  Each run writes only its own physical collection; publication is one fenced
  SQLite switch of `published_collection` (migration 011). Every bookkeeping
  write is fenced by the lease; superseded runs publish nothing.
- Last-run history and verified health are separate. Health comes only from a
  full inventory check (shape, ids, payloads, vectors vs cache), never a count;
  `sync` repairs by republishing from cache. Search reports history with
  `health_verified: false` (schema v2). No cross-store atomicity is claimed.
- `semantic_index_legacy.go` keeps FLH-040's unfenced methods solely so the
  FLH-041 probe compiles; production must not call them.

FLH-054 search query envelope and local E5 service:

- Semantic search embeds the trimmed query as the versioned envelope
  `{"representation":"concept_search_query_v2","type":"query","text":...}`
  (`ConceptSearchQueryEmbeddingText`). Unit queries and Concept documents keep
  `concept_embedding_text_v1`. Query vectors are never persisted.
- `tools/embedding/e5/` is an optional local HTTP service for the pinned
  `intfloat/multilingual-e5-base` revision (768 dimensions, CUDA only,
  safetensors, no remote code, no startup download). Role contract
  `flh_e5_role_prefix_v1` assigns `query: `/`passage: ` from the
  representation/type pair only and rejects anything else. Over 512 tokens is
  rejected, never truncated. No retry or fallback.
- Its manifest-derived `deployment_id` is used as `EMBEDDING_MODEL` and
  `EMBEDDING_MODEL_ID`. Any vector-defining change creates a new identity and
  index space. It binds loopback by default, or an explicit private address;
  it is not a public service. `tests/golden_inputs.json` is shared by the
  service's tests and the Go envelope tests.

FLH-073 read-only public demo (owner-authorized narrow mode):

- Opt-in only: `cmd/server -public-demo-artifact DIR`. Normal routes, defaults and
  wiring are unchanged without it. Demo mode never opens `DB_PATH`; it opens the
  artifact's `demo.db` read-only/immutable after checking the migration ledger,
  and refuses startup unless analyzer/extractor/embedding/semantic providers are
  rule-based/disabled. Mechanical-vector artifacts also need
  `-public-demo-allow-mechanical` (local smoke only).
- `NewPublicDemoBoundary` is the server-side allowlist (root and `/api`): GET/HEAD
  on health, keyword library search, Concept detail, unit source and
  `/knowledge-library/demo{,/semantic-search,/hybrid-search}`, plus static assets.
  Everything else is `404`, other methods `405`, before any handler runs.
- Semantic/hybrid in the demo accept only preset ids; the embedding provider
  returns cached vectors for exact preset envelopes only and has no network code.
  The existing semantic and hybrid services run over a read-only in-process index
  of artifact vectors (no Qdrant). Artifacts bind file hashes, vector identity,
  preset envelopes and a domain fingerprint; any mismatch refuses startup.
- Fixtures and tooling: `scripts/demo/flh073/`; operator guide
  `docs/PUBLIC_DEMO.md`. Mechanical vectors show mechanics, not relevance; a
  public release needs real-model vectors (release validation reports BLOCKED).

FLH-083 UI localization:

- `web/src/i18n/` provides English (default on first use, regardless of browser
  locale) and 简体中文 for application text in every workbench view and the public
  demo. An explicit choice is stored in `localStorage` (`flh.ui-locale.v1`);
  unavailable storage or an invalid value means English.
- Translate application text only. Never translate learner content, French
  examples, stored or AI-generated text, Concept identities, human notes, IDs,
  wire values/API fields, provider/retriever/model names, provenance, the
  decision vocabulary (SAME, NEW CONCEPT, BROADER, NARROWER, RELATED, DISTINCT,
  INVALID, RESTORE, CURRENT SAME) or raw server error details. Status values get
  display labels only.
- `zh-CN.ts` is typed to exactly the English keys; `i18n.test.tsx` checks
  placeholder parity. New UI text needs both catalogs, whole-sentence messages
  (no markup in strings, no sentences assembled from fragments), and outcome or
  notice text stored as message references so a language switch re-renders it.

Workbench theme (Endfield preview, opt-in):

- `web/src/theme.tsx` sets `data-theme="endfield"` on `<html>` only from the
  private workbench's Theme selector (`flh.ui-theme.v1`; anything else or
  unavailable storage = standard, the default). The public demo never sets it.
- `web/src/theme-endfield.css`: every selector starts with
  `:root[data-theme="endfield"]`; no `clip-path` (focus rings stay whole), no
  fonts, images or `url()`; reduced motion turns transitions off. Original CSS
  after hhikr/endfield-ui-skill's notes; never copy game art, logos or fonts.

FLH-095 bilingual explanations:

- Only an analysis explanation and a unit statement have English/Chinese
  variants. Migration 012 adds nullable `explanation_en/_zh`, `statement_en/_zh`,
  and feedback `corrected_explanation_en/_zh` + `reviewed_explanation_languages`.
  No backfill: NULL means the language was not recorded (legacy, Capture
  imports, fixtures).
- The primary `explanation`/`statement` remain what every existing consumer
  reads; for new bilingual rows they equal English. Identity, signatures,
  admission, retrieval and embedding representations never read the variants.
- Providers return both languages in the same explicit request (analyzer
  `…fr_l2_taxonomy_v1.explanation_en_zh_v1`, extractor `knowledge_extraction_v2`);
  a missing Chinese field is invalid output. Never add translation calls.
- Effective explanation per language has a basis (`unreviewed`, `reviewed`,
  `not_reviewed`, `corrected`, `outdated`, `unavailable`); feedback approves only
  languages it recorded as shown. Contract: `docs/ARCHITECTURE.md` §3.9.
- The workbench Explanation-language preference (`flh.explanation-language.v1`,
  default both) is separate from the UI locale and read-only.

FLH-097 AI-assisted Concept suggestions:

- Optional `SUGGESTION_PROVIDER=openai` (default `disabled`, reuses `OPENAI_*`)
  enables explicit, bounded generation (`POST /concept-suggestion-runs`, UUID
  `Idempotency-Key` required): at most 10 reviewable units, at most 5 candidates
  each (exact signature, then BM25 over the non-retired catalog minus DISTINCT
  Concepts), oversized text rejected, one provider call, no transaction held,
  output validated against the supplied IDs. Failures store a failed run only.
- Migration 013 stores runs/items/confirmations apart from every authority. A
  suggestion never writes membership, Concepts, judgments, distinctions,
  admission or preferred units, and is never a human label by itself.
- `POST /concept-suggestion-items/{id}/confirm` revalidates unit and target
  state in the same transaction as the human SAME (evidence reason
  `human_same_ai_suggestion`, linked to the item); one confirmation per item;
  never reassigns a resolved unit. M12 evaluation counts these SAMEs as
  unclassified provenance, not samples. No bulk acceptance, no background work.
- Contract: `docs/ARCHITECTURE.md` §7.6 and `docs/plans/FLH-097-concept-suggestions.md`.

FLH-084 AWS demo deployment preparation:

- `deploy/aws/` prepares (does not perform) the read-only public demo on one EC2
  instance: Terraform with region/architecture/instance type/AMI as variables,
  no security-group ingress (egress 443 only), Session Manager access with AWS's
  minimal instance policy plus `s3:GetObject` on the private artifact bucket's
  `releases/*`, IMDSv2, encrypted gp3, no credentials or URLs in user-data/state.
- `deploy/aws/host/flh-release` installs a CANDIDATE package only after the
  operator-supplied tarball SHA-256, tar-safety and `validate-release.sh` pass,
  switches `current` atomically, and requires the live
  `/knowledge-library/demo` identity to match the release; otherwise it restores
  the previous release. The unit binds 127.0.0.1 with an empty
  `HTTP_ALLOWED_HOSTS`; DNS (Namecheap) and public exposure stay frozen.
- Agents must not run `terraform plan/apply/destroy` or AWS commands; the owner
  runs `docs/AWS_DEMO.md`. `terraform fmt/init -backend=false/validate` and
  provider downloads were authorised for FLH-085 only. Decisions and cost:
  `docs/plans/FLH-084-aws-demo-deployment.md`.
- FLH-085: the committed `.terraform.lock.hcl` pins hashicorp/aws 6.69.1 for
  linux/darwin amd64+arm64 and windows amd64; do not `-upgrade` it unasked.
  User data is `deploy/aws/host/cloud-config.yaml.tftpl`;
  `scripts/validation/flh084/render_cloud_config.sh` renders it offline.
  Intended operation is continuous.

Recall Practice v1 (workbench, Knowledge Library):

- `web/src/pages/RecallPractice.tsx` is a private, session-only practice started
  from Concept detail. It uses only `GET /knowledge-library/concepts/{id}` and
  `GET /knowledge-library/units/{id}/source`; candidates are backend
  `supporting_units`, re-checked via the source read. The learner selects (none
  preselected, at most 5 of the first 10).
- Questions are shown without title, statements, examples or context; the
  reveal is the stored unit statement (Explanation-language preference) labelled
  as a reference, not a grading rubric. No answer judging, score, schedule or
  persistence: attempts and self-checks stay in component state, never in
  requests, logs or browser storage. Never offered in the public demo.

Exam Listening Lesson v1 (private workbench):

- Migration 014 adds append-only `listening_materials` (YouTube link parsed as
  text, never fetched), `listening_transcripts` (learner-supplied segments;
  timestamps only where the source gave them) and `listening_exercises`
  (completed content or a non-secret failure code, with
  `openai:<model>:listening_exercise_v1` provenance). Contract:
  `docs/ARCHITECTURE.md` §4.3 and Appendix A.15.
- Optional `LISTENING_PROVIDER=openai` (default `disabled`, reuses `OPENAI_*`)
  enables one explicit `POST /listening/materials/{id}/exercises` per click. No
  transcript → 409 without a call; output is validated against that transcript
  (segment references, verbatim excerpts, no invented clock times); failures are
  stored, never retried. Reads and video links never call a provider.
- The UI hides transcript, answers and notes until reveal; answers and
  self-checks stay in component state. A missed point becomes a learning record
  only through an explicit `POST /captures` (`source: manual`). Never in the
  public demo: not on its allowlist, tables must be empty in demo artifacts.
- Do not download YouTube media, scrape captions or run ASR.

Exam Reading v1 (private workbench):

- Migration 016: `reading_lessons` (learner or authored; source link stored,
  never fetched), `reading_passages` (versions of paragraphs `p1…`, exact
  wording), `reading_exercises` (against one passage version; `authored:<pack>`
  or `openai:<model>:reading_exercise_v1`), `reading_preparations` (the Daily
  Listening attempt-first recovery rules). Contract: `docs/ARCHITECTURE.md`
  §4.5, A.17.
- `internal/reading/pack/reading_pack_v1.json` is embedded and validated at startup
  (`domain.ParseReadingPack`). Importing an example makes no model call.
  `READING_PROVIDER=openai` (default `disabled`, reuses `OPENAI_*`) enables one
  explicit generation per click.
- Every evidence excerpt must occur exactly once in its paragraph; the UI
  highlights it only after reveal. The passage stays visible; answers,
  explanations and highlights stay hidden until reveal. A missed point is a
  capture (`source: manual`) on explicit confirmation only. Never in the
  public demo.

Exam Writing v1 (private workbench):

- Migration 017: `writing_tasks` (learner or authored, unique `prompt_id`),
  `writing_drafts` (immutable versions 1…20; an unchanged text is refused),
  `writing_feedback` (about exactly one `draft_id`;
  `openai:<model>:writing_feedback_v1`), `writing_feedback_requests` (the
  Daily Listening attempt-first recovery rules). Contract:
  `docs/ARCHITECTURE.md` §4.6, A.18.
- `internal/writing/prompts/writing_prompts_v1.json` is embedded and validated
  at startup (`domain.ParseWritingPrompts`). `WRITING_PROVIDER=openai` (default
  `disabled`, reuses `OPENAI_*`) enables one explicit feedback request per
  click. Drafting, revising and comparing never call a provider.
- The model cannot send grounding. The server grounds each quote against that
  version's exact text: `located` (exactly once, rune `start`), `ambiguous`
  (repeated, no position) or `not_found`. Never re-attach a report to another
  version or carry a correction over. No score. A mistake is a capture
  (`source: manual`) on explicit confirmation only; no Concept, no mastery.
  Never in the public demo.

Speaking v1 (private workbench):

- Migration 018: `speaking_exercises` (authored prompts only, unique
  `prompt_id`), `speaking_takes` (audio METADATA only: type, size, SHA-256,
  browser-measured duration; there is no audio column), `speaking_transcriptions`
  + `speaking_transcription_requests`, `speaking_transcripts` (confirmed,
  immutable versions; origin `transcription`/`corrected`/`typed`),
  `speaking_feedback` + `speaking_feedback_requests` (about exactly one
  transcript version). Contract: `docs/ARCHITECTURE.md` §4.7, A.19.
- Recording and playback stay in the browser and send nothing. Never store
  audio (no column, file, log or browser storage). Audio leaves the browser
  only on an explicit transcription request, as base64 in JSON (do not loosen
  the browser boundary for it), checked first: accepted type, size, magic
  bytes and the take's SHA-256.
- `SPEAKING_TRANSCRIPTION_PROVIDER=openai` (+ `SPEAKING_TRANSCRIPTION_MODEL`)
  and `SPEAKING_PROVIDER=openai` are opt-in, independent and default
  `disabled`. No language field, no prompt to the transcriber.
- `SPEAKING_TRANSCRIPTION_PROVIDER=local` sends the take to the local Whisper
  service (`tools/speaking`, `tools/speaking/CONTRACT.md`) at
  `SPEAKING_TRANSCRIPTION_BASE_URL` with its own
  `SPEAKING_TRANSCRIPTION_TIMEOUT` and no key, so it runs beside OpenAI
  feedback. `SPEAKING_TRANSCRIPTION_MODEL` is the service's `deployment_id`,
  stored as `local:<deployment_id>:speaking_transcription_v1`; an answer naming
  another deployment is refused. Agents never run AWS commands for it.
- Feedback reads the confirmed text only. The server grounds quotes against
  that version. Categories exclude spelling, punctuation and pronunciation,
  and comments about pronunciation or scores are refused as `invalid_output`.
  A mistake is a capture (`source: manual`) on explicit confirmation only.
  Never in the public demo.
- Practice overview (`GET /speaking/practice`) and NDJSON export (`GET
  /speaking/export`) are read-only and derived on every read: a take's
  `state`, one queue item per exercise from its latest take, and counts in
  which only `feedback_ready` on the latest confirmed version is completed
  (a later request on that version never undoes it). Never drop a started,
  incomplete exercise from the queue because a provider is off: the reason
  follows from the take's state (`review_without_feedback` when feedback is
  off), and `request`/`request_enabled` say what can be sent now; failed and
  unknown stay failed and unknown. Self-review ticks stay in the page.
  The export never holds audio and has no import. The same audio SHA-256 in
  one exercise replays the existing take (`take_conflict` if its metadata
  differs); a typed save replays the latest take while it is typed and has no
  transcript. An exercise keeps its started wording; `pack_status` reports a
  corrected set and `current_prompt` shows it read-only (practising it needs
  a migration: `docs/plans/SPEAKING-PROMPT-REVISIONS.md`). Contract:
  `docs/ARCHITECTURE.md` §4.7, A.19.

Review Today (private workbench):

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
- Web typecheck is `npm run typecheck` (`tsc -b --noEmit`). `tsc --noEmit -p .`
  checks no file, because `tsconfig.json` lists none.
- `learning_history_export_v1` (`/learning-history/*`, `cmd/history-export`):
  never export audio or credentials; texts only on request; the import
  preview never writes (there is no import). Keep `cmd/history-export`
  writing only plain names inside the chosen directory, without overwriting.

Mistake Notebook v1 (private workbench):

- Optional `source_ref` on `learning_capture_v1` (`listening_item`,
  `reading_item`, `writing_correction`, `speaking_improvement` + record id +
  1-based item; `attempt` only for listening/reading when the learner ticks
  it). Validated against stored items by `MistakeSourceResolver` (422
  otherwise) and stored in `learning_capture_sources` (migration 019) in the
  capture's transaction. The fingerprint includes it only when present.
- `UNIQUE(type, record_id, item)`: a second record for the same item is
  `409 source_already_saved` with the existing `entry_id`. Never link old
  records by parsing prose or capture IDs; never backfill or rewrite them.
- `mistake_retry_marks` is append-only and learner-explicit; a mark is not a
  Concept judgment, score or schedule. Retry sessions keep answers and
  self-checks in the page only.
- Grammar/Vocabulary views (`concept_kind_view_v1`) classify active Concepts
  only by the kinds of current supporting units (all grammar / all
  vocabulary); everything else stays unclassified. Reuse the Knowledge
  Library search and Concept IDs; no second catalog. Contract:
  `docs/ARCHITECTURE.md` §4.8, A.20. Never in the public demo.
- Sections v1: the **Home** tab (`LearningHome.tsx`) only opens the seven
  sections. Items label the reference `authored` or `generated` (from stored
  provenance) and keep the learner's side apart; items stay on their source
  version (`latest_version` flags a newer one); an unresolvable source degrades
  that item only (`source_status`), never the list, and is never guessed.

Mock Exam v1 (private workbench):

- Migration 020: `exam_sessions` (start under a UUID `Idempotency-Key`, server
  `deadline_at`, forms/pack hashes), `exam_session_items` (frozen authored
  questions with content hashes), `exam_answers` (append-only, accepted only up
  to the deadline inside the write transaction), `exam_submissions` (one per
  session). State is derived (submitted, else expired after the deadline);
  reads never write. Contract: `docs/ARCHITECTURE.md` §4.9, A.21.
- Forms (`internal/exam/forms/`) reference reading-pack questions only and are
  validated at startup; choices are the authored answer and authored wrong
  answers. No provider, no official score or level.
- Keys, explanations, reasons and evidence only in `result` (closed sessions).
  Repeat submit with the same final answers replays; other answers `409`.
  A missed point is an explicit capture of the same authored `reading_item`.
  Never in the public demo: not allowlisted, tables empty in demo artifacts.

Daily Listening (pull, prepare, notify):

- One pull, `ListeningDailyService.Pull`, shared by "Pull now"
  (`POST /listening/pull`) and `cmd/listening-pull` (`/app/listening-pull`;
  `flh-daily.sh listening-pull [--scheduled]`), both built by
  `listening.NewServices`. The server runs no scheduler; `scripts/daily/systemd/`
  holds an example timer that agents must never install or enable.
- Opt-in parts, all `disabled` by default: `LISTENING_PLAYLIST_SOURCE=youtube`
  (official playlistItems metadata only, bounded, key in a header);
  `LISTENING_AUTO_PREPARE=daily` (needs `LISTENING_PROVIDER=openai`; at most one
  attempt per local day in `LISTENING_TIMEZONE`, shared by button, command and
  timer); `LISTENING_NOTIFY=telegram` (needs the daily preparation; title only,
  only for the lesson that pull prepared). Video IDs are recorded once; a new
  video waits for the learner's transcript and is never announced.
- Migration 015: `listening_pull_runs` (one running row, lease; interrupted
  when expired), `listening_playlist_items`, `listening_preparations`,
  `listening_notifications`. Attempts are inserted before the outside call
  (start rules in the same write transaction) and finished once. Explicit and
  pull preparations share one path.
- No automatic retry. A timeout or a lost response after sending is `unknown`;
  pulls never retry failed or unknown attempts; an explicit retry after an
  unknown outcome needs `confirm_unknown_retry`. Clients look a lost response
  up by its key before resending, and resend only the same key. Handlers detach
  the work from client cancellation. Contract: `docs/ARCHITECTURE.md` §4.4, A.16.
- Never in the public demo: demo startup refuses any part enabled, routes are
  not allowlisted, the four tables must be empty.

Authored listening scripts (workbook):

- Migration 021 (018–020 are reserved for the private stack) rebuilds
  `listening_materials` with `source_kind` (`youtube`/`authored_script`) and a
  unique `pack_script_id`. A CHECK requires a link on YouTube rows and forbids
  one on scripts. The rebuild keeps IDs and the AUTOINCREMENT counter; its
  statement order settles the deferred foreign keys (see the migration header).
- `internal/listening/pack/listening_scripts_v1.json` is generated by
  `tools/workbooks` (`build`; `check` fails when stale) and validated at startup
  (`domain.ParseListeningScriptPack`). `POST /listening/scripts/{id}` imports a
  script, its lines (transcript v1, speakers, no timestamps) and its authored
  exercise (`authored:flh_listening_script_pack_v1`) in one transaction, with no
  model call. Replay is 200; changed content is 409 `script_conflict`; a learner
  transcript on a script is 409 `authored_script`.
- Never fabricate a link, video ID, playback position or timestamp for a script.
  Authored-only item fields (`id`, `choices`, `wrong_answers`,
  `accepted_alternatives`, `evidence`) are refused in generated content. A
  script is never a playlist item, so pulls never select or announce it. Not in
  the public demo (routes not allowlisted).
- A script's exercise is fixed: `POST /listening/materials/{id}/exercises` on a
  script is `409 authored_script` before any attempt or call, and the lesson
  read's `current_exercise_id` is always the authored exercise (an older
  generated row stays stored, unshown). YouTube preparation is unchanged
  (ARCHITECTURE.md §4.3, pinned by tests).
- Pack corrections keep item IDs, lines and answer positions. A stored
  revision (transcript version N + its authored exercise) is never rewritten:
  reads report `script_revision.pack_status`; only an explicit, previewed
  `POST /listening/materials/{id}/script-update` (`from_revision`,
  `pack_fingerprint`) appends the next revision, replays when already applied
  and is `409 stale_preview` otherwise. Previews align lines by content, so a
  removed line is listed once and the lines it renumbers are folded. Never update on lesson load. Notebook
  records keep their exercise ID (the revision the learner saw). No migration.
  Re-import of an outdated lesson stays `409 script_conflict`.
- Listening questions must rest on their script: `python3 -m flh_workbooks
  check` runs the evidence audit (no reading-text facts, every reason cites a
  line, no option showing another question's answer, every answer anchor heard
  in the script unless `REVIEWED_ANSWER_CONTEXT` records a person's judgement)
  and builds every study pack (transfer answers must be heard in their own
  dialogue).

## Design Priorities

1. Preserve original learning questions without information loss.
2. Keep AI-generated metadata separate from original user data.
3. Keep every workflow complete from input to persistent storage.
4. Preserve history: prefer append-only, versioned records over in-place edits.
5. Add higher-level features (review generation, scheduling) only after the
   layers they depend on work reliably.

## Core Data Principles

Every learning record should preserve:

* Original user input
* Original surrounding context
* Creation and update timestamps
* Detected learning category
* AI-generated explanation
* Confidence or uncertainty metadata
* Corrections and later review history

The original user input is the source of truth.

AI classifications and explanations are editable metadata. They must never
replace or silently rewrite the original record. Human corrections and feedback
are stored as additional immutable records, never by mutating the analysis they
refer to.

## Architecture Principles

* Keep HTTP transport, business logic, persistence, and AI integration separate.
* HTTP handlers must not contain direct database logic.
* AI output must be validated before storage.
* Database schema changes must use explicit migrations.
* Prefer stable core tables plus extensible metadata over uncontrolled
  AI-generated schema changes.
* Do not introduce distributed services, Kubernetes, event buses, or complex
  agent orchestration unless a demonstrated requirement justifies them.
* Prefer standard libraries and mature dependencies.
* Keep components replaceable through small interfaces.

## Development Workflow

For non-trivial tasks:

1. Inspect relevant working-tree files and task context without Git/GitHub commands.
2. Explain the existing behavior and constraints.
3. Propose a concise implementation plan.
4. Identify exact files that will be created or modified.
5. Implement only the requested scope.
6. Format changed files.
7. Run relevant tests.
8. Report changed files, commands executed, test results, and unresolved risks.

For small and obvious fixes, proceed after inspecting the affected files.

## Agent Roles and Coordination

These are task-assignment defaults, not claims about model capability. The human
owner may override them for an explicitly scoped task.

* **Claude Code owns large tasks:** cross-layer features, substantial refactors,
  daily-use workflow changes, release/deployment work, and integration of a
  coherent milestone. Before implementation, inspect the relevant code, agree on
  contracts, and divide the task into reviewable steps with acceptance criteria.
  Large scope does not authorize unrelated changes or a whole-repository rewrite.
* **Codex owns small, bounded tasks:** focused bug fixes, validation, targeted
  tests, documentation corrections, and isolated helpers. Codex also performs
  bounded sanity checks and independent reviews of Claude's changes.
* Either tool may review the other's work. A review assignment is read-only
  unless the human owner explicitly transfers implementation ownership.
* Claude Code backed by Kiro credits and Claude Code backed by a personal
  subscription are separate sessions of the same role. Neither is automatically
  a coordinator or entitled to edit the other's files. Provider configuration and
  credentials stay outside this repository.

### One writer by default

One shared working tree has one implementation owner at a time. Other agents
may inspect files and report findings, but must not edit, run mutating formatters,
install dependencies, regenerate code, or update snapshots in that working tree.
Use read-only checks or isolated temporary output; defer checks that would
rewrite shared outputs until the implementation owner finishes.

Before modifying files, every implementation task must identify:

1. Task ID or descriptive name and acceptance criteria.
2. Implementation owner and provided working directory.
3. Exact files or bounded directories it owns.
4. API, schema, and shared-file dependencies.
5. Validation commands and isolated test database/output locations.

If ownership is missing or ambiguous, inspect and propose the scope first;
do not start a second writer. Do not take over an active task merely because its
owner is waiting, slow, or has hit a usage limit.

### Parallel work and shared contracts

* Prefer separate working copies prepared by the human owner for concurrent
  implementation. Different machines do not isolate a shared NAS-mounted folder.
  Agents must not create branches/worktrees themselves.
* The human owner must confirm disjoint file ownership and compatible contracts
  before parallel edits. Never have two agents edit the same file concurrently,
  including this document and task-status files.
* Schema/migration allocation, shared domain types, HTTP DTOs, API client types,
  dependency manifests/lockfiles, global configuration, Makefile and CI changes
  require one designated owner. Agree on these before dependent implementation.
* Migration numbers are allocated only by the human owner, in the round plan that
  assigns the implementing task (number, file name, owning lane). A lane never takes
  a number by writing `migrations/0NN_*.sql` first, and a proposal names the number
  it asks for as "proposed". A reserved number does not exist until its file merges;
  documents say "reserved", not "used". (R6-WB-009: 022 was taken by vocabulary while
  practice storage still proposed it.)
* If a task needs another owner's file or a contract change, report the dependency
  and continue independent in-scope work. Do not make a competing edit.
* Do not run repository-wide formatting, auto-fixes, dependency upgrades, or
  generated-file updates while another implementation task is active.
* Tests use separate temporary databases, output directories and ports. Never
  share a writable test database or mutate the user's daily database.
* Temporary discussion belongs in per-task notes under docs/plans/ when useful;
  a note's file has one owner. Do not invent a shared editable lock file as a
  guarantee of mutual exclusion.

### Handoff and review

The implementation owner reports the modified files, contract changes,
validation evidence, pending work and known risks, then stops editing before
ownership transfers. The receiving agent rereads the current files and must not
overwrite newer work using a stale snapshot.

Review findings must name the affected location, concrete failure scenario,
impact and suggested verification. Report findings instead of silently patching.
The implementation owner fixes valid findings and runs relevant checks.
The human owner integrates separate copies and owns all Git/GitHub operations.
After integration, validate the combined working tree; separate passing checks
alone do not prove integration correctness.

Do not spawn further coding agents, expand file ownership, or start an unattended
multi-agent loop unless explicitly requested for that task.

## Working Rules

* Never claim a command or test passed unless it was actually executed.
* Do not silently modify unrelated files.
* Do not delete user work merely because another structure seems cleaner.
* Do not place credentials, tokens, account data, or local machine paths in Git.
* Do not read or expose `.env`, credential databases, SSH keys, or secret files.
* Keep working-tree changes small and focused so the human owner can commit them
  cleanly.
* Update this document when real project commands or architecture change.
* Coding agents must not run Git or GitHub commands at all, including read-only
  inspection. The human owner exclusively controls branches, staging, commits,
  pushes, pull requests, merges, and rebases. Coding agents work only from the
  provided working tree: they inspect files, modify the requested scope, format,
  test, and report.

## Documentation

Use:

* `README.md` for setup and user-facing project information (concise; no
  milestone history or full API reference)
* `docs/ARCHITECTURE.md` for the canonical current design, one section per
  topic, with the HTTP API reference in its Appendix A
* `docs/RELEASE.md`, `docs/QUICKSTART.md`, `docs/DEMO.md` for operations,
  first run and the synthetic demo
* `docs/plans/` for temporary implementation plans when useful, and
  `docs/validation/` for task evidence; both are historical records, kept in
  place and not rewritten
* `docs/history/` for the evidence-linked development history, and
  `docs/blog/` for retrospective article drafts (not published posts)
* `AGENTS.md` for durable instructions to coding agents

Documentation should describe the implemented system, not an imaginary future
platform. Keep temporary, task-specific instructions out of this file.

Every completed implementation task must ensure that `README.zh-CN.md` exists as
the maintained Simplified Chinese companion to `README.md`. When user-facing
behavior, setup, commands, API contracts, or architecture documented in the
English README changes, update the corresponding Chinese documentation in the
same task.

## Definition of Done

Before declaring a task complete:

1. Relevant files are formatted.
2. Relevant automated tests pass.
3. Error paths are handled.
4. Documentation is updated when behavior changes.
5. No credentials or generated local files are included.
6. The final report names modified files and validation commands.
7. The final report ends exactly with a suggested commit message for the human
   owner. The agent must only suggest it, never execute it.
8. The final report includes an executable `git add -- ...` command listing only
   the files modified for the task. The agent must display the command for the
   human owner and must never execute it.

```text
Suggested commit message:
<type>: <concise description>
```

## Scope Discipline

The existing React/Vite/TypeScript workbench may be extended for personal daily
use: capture import, learning-record browsing, explicit analysis/extraction,
concept review, and correction. Keep business rules and current authority in the
backend; UI convenience must not change annotation semantics.

AI-assisted batch resolution suggestions are within the current roadmap.
Suggestions must remain separate from CURRENT SAME and human labels. Human
acceptance must validate current state and preserve auditable provenance.
Automatic application of AI suggestions is not part of this phase.

AI-assisted resolution suggestions may use semantic judgment, but must remain
advisory. This does not authorize training a resolver or automatically applying
its decisions. Roadmap permission is not an instruction to implement the whole
roadmap in a single task.

Existing retrieval and embedding capabilities may be maintained, tested, and
fixed. New model experiments and retrieval capabilities are deferred.

Release packaging, production frontend/API wiring, health/readiness,
structured logging and backup/restore are within the current roadmap.
Choose a simple deployment path and implement only the assigned task.

Unless explicitly requested, do not introduce:

* Advanced or general-purpose agents
* Automatic schema rewriting
* Recommendation systems
* New embedding, vector-search, or semantic-retrieval capabilities
* Learned or automatically applied concept resolvers
* Review scheduling or mastery systems
* Speech processing
* Authentication, multi-user features, or commercial product expansion
* Additional AI providers or automatic provider fallback
* Automatic retry systems, streaming, or batch analysis beyond the
  explicitly scoped batch resolution suggestions
* Usage or billing dashboards
* Infrastructure or architecture changes unrelated to the current task

## Human-Owned Git Workflow

The human owner exclusively manages branches, staging, commits, pushes, pull
requests, merges, and rebases. Coding agents do not inspect or operate on Git or
GitHub state; they modify, format, test, and report working-tree files only.

