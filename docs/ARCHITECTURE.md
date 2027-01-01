# Architecture

This is the canonical description of how French Learning Hub works **today**.
Each topic is explained once here; other documents link to it instead of
repeating it. Where a section notes the milestone or task that introduced or
later corrected a behaviour, that label is for traceability only — the narrative
of how the design evolved, with dates and evidence, lives in
[docs/history/](history/README.md).

- Operations (Docker release, backup/restore, upgrades, browser boundary
  settings): [RELEASE.md](RELEASE.md).
- First run: [QUICKSTART.md](QUICKSTART.md). Synthetic demo: [DEMO.md](DEMO.md).
- Workbench behaviour in detail: [web/README.md](../web/README.md).
- HTTP endpoints, request/response examples and status codes:
  [Appendix A](#appendix-a-http-api-reference) at the end of this document.

## Contents

1. [Purpose and design principles](#1-purpose-and-design-principles)
2. [System overview](#2-system-overview)
3. [Source records and interpretation](#3-source-records-and-interpretation)
4. [Capture import and the capture CLI](#4-capture-import-and-the-capture-cli)
5. [Knowledge extraction and admission](#5-knowledge-extraction-and-admission)
6. [Concepts: identity, membership and support](#6-concepts-identity-membership-and-support)
7. [Human annotation](#7-human-annotation)
8. [Annotation dataset and retrieval research](#8-annotation-dataset-and-retrieval-research)
9. [Knowledge Library](#9-knowledge-library)
10. [Runtime, configuration and the HTTP boundary](#10-runtime-configuration-and-the-http-boundary)
11. [Persistence, migrations and recovery](#11-persistence-migrations-and-recovery)
12. [Deliberately not built](#12-deliberately-not-built)
- [Appendix A: HTTP API reference](#appendix-a-http-api-reference)

## 1. Purpose and design principles

Create a persistent personal knowledge system for French learning.

The application should preserve questions and learning context that would
otherwise disappear inside individual chat conversations.

The learner's original words are the source of truth. Everything a machine or a
person later says about them — an analysis, a correction, an extracted unit, a
Concept decision — is stored as separate, versioned or append-only metadata that
never rewrites the original.

Design principles:

1. Store raw learning records before attempting advanced classification.
2. Treat categories as changeable metadata.
3. Preserve database history through migrations.
4. Let AI propose structural changes, but never silently rewrite production data.
5. Prefer simple, replaceable components.
6. Build from real usage data rather than imagined future requirements.

The system is a single-user learning-data service and research instrument. It
is not a chatbot, a consumer course, a review scheduler, a mastery engine, or an
automatic ML resolver; see [§12](#12-deliberately-not-built).

## 2. System overview

The service is one Go HTTP process backed by one SQLite database, plus an
optional React/Vite/TypeScript workbench that can be served by the same process.

```text
HTTP request
    -> transport layer          (internal/transport/http: routing, DTOs, status mapping)
    -> application use case     (internal/application)
    -> domain rules/interfaces  (internal/domain)
    -> SQLite repository        (internal/storage/sqlite, embedded migrations)
```

HTTP handlers hold no database logic, and the application layer depends only on
small domain interfaces (repositories, `Analyzer`, `Extractor`,
`EmbeddingProvider`). Provider adapters live in their own packages and are
selected at startup.

<!-- doc-facts:begin source-tree -->
```text
cmd/capture                           a thin CLI for the French Learning Hub POST /captures endpoint
cmd/extraction-render                 an offline tool for the knowledge-extraction dataset
cmd/flh-migrate                       inspects the migration gate of a database and records a verified backup for it
cmd/history-export                    writes a portable learning history export from a running server into a directory you choose
cmd/listening-pull                    runs the Daily Listening pull
cmd/obsidian-export                   writes learning records as Markdown notes into an Obsidian vault
cmd/semantic-index                    runs the explicit, operator-initiated semantic index operations
cmd/server                            runs the French-learning HTTP API
internal/analyzer                     the local rule-based, OpenAI and Anthropic implementations of domain.Analyzer
internal/application                  use cases that coordinate domain objects and the repository
internal/captureclient                a thin HTTP client for the French Learning Hub POST /captures endpoint
internal/clientauth                   lets the command-line clients reach a server that runs with FLH_AUTH_MODE=session
internal/config                       loads runtime configuration from the process environment and an optional .env file in the working …
internal/dictionary                   the read-only local word lookup behind "click a word to see its meaning" in Reading and Listening
internal/domain                       the core learning-record entities and the repository interface
internal/embedding                    replaceable text-to-vector provider adapters for semantic retrieval
internal/exam                         the authored Mock Exam v1 forms
internal/extractor                    knowledge-extractor implementations
internal/historyexport                writes a learning history export into a directory the learner selected, and never anywhere else
internal/learningunits                a read-only Go reader for the extraction lane's experimental flh_learning_units_v1 export
internal/listening                    the Exam Listening Lesson v1 exercise generator
internal/listening/listeningfake      local stand-ins for the three outside services Daily Listening talks to
internal/llm                          what the model-backed providers share
internal/llm/anthropic                a minimal Anthropic Messages API client for structured output through one strict tool
internal/llm/anthropic/anthropicfake  a local stand-in for the Anthropic Messages API, for tests only
internal/obsidianexport               writes learning records as Markdown notes into an Obsidian vault's FLH/ folder
internal/publicdemo                   implements the FLH-073 read-only public demo
internal/reading                      the Exam Reading v1 exercise generator
internal/speaking                     the Speaking v1 providers
internal/speaking/speakingfake        a local stand-in for the OpenAI transcription endpoint
internal/starter                      the embedded starter course
internal/storage/sqlite               a SQLite-backed implementation of the domain repository, plus helpers to open the database and …
internal/suggester                    the FLH-097 Concept membership suggester
internal/tenancy                      an unwired accounts experiment: one SQLite database per account, served by one process
internal/transport/http               adapts HTTP requests to the application use cases
internal/vectorindex                  the disposable vector-store adapter used by the semantic index
internal/writing                      the Exam Writing v1 feedback generator
migrations                            embedded .sql migrations
examples/captures                     example learning_capture_v1 documents
web                                   workbench (React + Vite + TypeScript); its views are listed in section 10.4
scripts/demo/flh034                   synthetic Knowledge Library demo (isolated database, local stub extractor)
```
<!-- doc-facts:end source-tree -->

The end-to-end data flow, from the learner's question to the research reports:

```text
learner input
  -> Entry
  -> Analysis
  -> Feedback / Effective Analysis
  -> explicit Knowledge Extraction
  -> KnowledgeConcept / human annotation
  -> Knowledge Library (read-only search and provenance)
  -> Dataset v1 / Quality Report
  -> Retrieval Evaluation / Comparison
  -> Experiment Dashboard
```

The default configuration runs Entry, local Analysis, Capture and the read-only
inventory without any API key. Knowledge extraction is unavailable while
`EXTRACTOR_PROVIDER=disabled`; a fresh database needs extracted units and explicit
human annotations before the Concept dataset and retrieval reports become
meaningful.

The active ownership chain for one learning record:

```text
learner-authored source truth -> Entry
versioned machine interpretation -> Analysis
human correction/review -> Feedback
current interpreted view -> Effective Analysis / Inventory
```

## 3. Source records and interpretation

### 3.1 Entry: the learner-authored source record

`Entry` is exclusively the learner-authored source record: ID, original input,
original context, and timestamps. It has no category, explanation, or confidence
fields, and the normal Entry repository and HTTP responses neither select nor
expose such values.

Migration `001_create_learning_entries.sql` historically created nullable
`category`, `explanation`, and `confidence` columns before milestone 2 established
the versioned Analysis model. Those columns remain physically present so existing
databases created from the original migration continue to open without a table
rebuild or rewritten migration history. They are legacy compatibility storage
only: active Entry reads/writes ignore them, no values are migrated or synthesized,
and they carry no current domain or API authority.

### 3.2 Versioned analysis

AI-generated metadata is stored separately from the original entry as versioned
`entry_analyses` rows. One entry may have many analyses; each is immutable and
carries an incrementing per-entry `version`, giving an audit trail. The original
`learning_entries` row is never modified when an analysis is produced.

Analysis flow:

HTTP request (POST /entries/{id}/analysis)
    -> transport layer
    -> application AnalysisService
        -> domain repository (load entry)
        -> domain Analyzer (produce metadata)
        -> AnalysisResult.Validate (reject invalid metadata)
        -> domain AnalysisRepository (append versioned record)

The `Analyzer` interface lives at the domain boundary. Milestone 2 ships a
deterministic rule-based analyzer (`internal/analyzer`) so the full workflow
runs and is testable without any external AI provider; an
OpenAI-backed implementation (milestone 4) and, since R6, an Anthropic-backed one
sit behind the same interface
([§3.3](#33-analyzer-providers)), chosen at
startup without touching the transport, application, or storage layers.

Validation before storage: `category` and `explanation` are required and length
bounded, `confidence` must be in `[0, 1]`, and `uncertainty` is bounded
free-form text. Metadata that fails validation is rejected with HTTP `422` and
never reaches the database.

Endpoints:

- `POST /entries/{id}/analysis` — analyze an entry, append a new version.
- `GET  /entries/{id}/analyses` — list an entry's analyses, oldest first.

### 3.3 Analyzer providers

The analyzer is selected at startup by `AI_PROVIDER`, with no change to the
`POST /entries/{id}/analysis` endpoint or its response shape. Provider selection
lives in a small factory (`analyzer.New`) rather than being spread through
`main.go`; the chosen `Analyzer` is passed to the existing `AnalysisService`, so
the flow is unchanged:

    HTTP handler -> AnalysisService -> domain.Analyzer -> AnalysisResult.Validate -> append entry_analyses

- **rule-based** (default): the local deterministic analyzer. No external calls,
  no cost. Provenance `rule-based` (unchanged).
- **openai** (opt-in): `analyzer.OpenAI` calls the OpenAI Responses API using
  the standard-library HTTP client (no SDK dependency). It sends `POST
  /responses` with `store: false` and no tools or conversation state. The
  request uses a two-message `input` array: a trusted `developer` message
  carrying the taxonomy instruction, and a `user` message carrying the entry as
  a serialized JSON payload (`entry_id`, `entry_content`, `original_context`,
  …), each as an `input_text` content part. Keeping the entry in its own user
  message — never merged into the developer instruction — is a deliberate
  separation of trusted instructions from untrusted entry data, not just a
  match of the documented example. It requests strict JSON-schema structured
  output with `additionalProperties: false` and a `category` `enum` derived from
  the domain taxonomy, mapping exactly onto `AnalysisResult`. The model is
  instructed not to rewrite or normalize the original entry. Provenance is
  `openai:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1`, where the prompt
  version is a code constant: the taxonomy version plus the bilingual
  explanation contract. Provenance itself needed no database column — the
  existing `entry_analyses.analyzer` TEXT column carries it.
- **anthropic** (opt-in): `analyzer.Anthropic` calls the Anthropic Messages API
  with the same instruction and payload; the result is the input of one strict
  tool and goes through the same decoding and validation (operational notes
  below). It reads the `ANTHROPIC_*` settings.

Categories are a shared domain concept, not a provider detail. The
`fr_l2_taxonomy_v1` taxonomy (vocabulary, grammar, morphology, orthography,
pronunciation, pragmatics, discourse, comprehension, translation, mixed, other)
lives in `domain` as the single source of truth. `AnalysisResult.Validate`
normalizes the category (trim + lowercase) and rejects any value outside the
taxonomy, so the database never stores provider-specific category systems. Both
analyzers map onto it: the rule-based analyzer emits taxonomy values directly
(e.g. `comprehension`/`grammar`/`vocabulary`/`other`), and the model-backed
analyzers constrain output via the schema enum, which is validated again before
storage.

Configuration is validated at startup (`config.Load`): an unknown `AI_PROVIDER`
(including `disabled`: the analyzer has no off state, `rule-based` is the local
no-cost choice), `openai` without `OPENAI_API_KEY`/`OPENAI_MODEL`, or `anthropic`
without `ANTHROPIC_API_KEY`/`ANTHROPIC_MODEL`, is a fatal startup error rather
than a silent fallback. No model has a built-in default. The API key is never logged or placed in error
messages. `OPENAI_TIMEOUT` (default 8s) is kept below `HTTP_WRITE_TIMEOUT`
(default 10s) so a provider request cannot normally outlive the response
deadline.

Error model: provider failures never create an analysis and never fall back to
rule-based mid-request. A fired timeout (or deadline-exceeded context) wraps
`ErrProviderTimeout` → HTTP `504`; network failures, upstream HTTP errors
(401/403/429/5xx), and structurally unusable responses (malformed JSON,
missing/refused/incomplete output) wrap `ErrProviderUnavailable` → HTTP `502`.
Well-formed output that fails domain validation stays `ErrValidation` → `422`,
consistent with the rule-based path. Public error messages are generic; detail
is preserved through error wrapping for logs and tests but never leaks the API
key, Authorization header, full provider response, or original learning content.
Provider error bodies are read through a bounded reader. No retries are
performed.

Failure reason codes (R6-EXT-046). Analysis and extraction failures keep the
statuses above and add a stable `code` to the JSON body; the provider client logs
one line per failed call with the upstream status and the code (never the key,
headers, bodies or learner text), and one line per answered call with the token
counts (`provider usage: … input_tokens=N output_tokens=N`). Usage is logged, not
stored.

| Upstream | `code` | Status |
|---|---|---|
| 401, 403 | `provider_auth_failed` | 502 |
| 402 | `provider_billing` | 502 |
| 429 | `provider_rate_limited` | 502 |
| 404, 410 (model unknown, retired or not available to the key) | `provider_model_unavailable` | 502 |
| 4xx asking for the `anthropic-workspace-id` header (organization key, `ANTHROPIC_WORKSPACE_ID` not set) | `provider_workspace_required` | 502 |
| other 4xx | `provider_request_rejected` | 502 |
| 5xx, overloaded, network failure | `provider_unavailable` | 502 |
| deadline | `provider_timeout` | 504 |
| refusal | `provider_refused` | 502 |
| unusable output (not JSON, no tool call, truncated) | `invalid_output` | 502 |
| parsed output with an unexpected, missing or null field, or a value the domain rejects | `invalid_output` | 422 |

Structured output is decoded strictly for both providers: an extra key, a
missing key or a null where none is allowed is `invalid_output`; nothing is
dropped or zero-filled.

Operational notes:

- `AI_PROVIDER=openai` calls the OpenAI Responses API; that usage is billed by
  OpenAI and is separate from any ChatGPT subscription. (`anthropic`, next, is the
  other hosted analyzer.)
- `AI_PROVIDER=anthropic` calls the Anthropic Messages API (raw HTTP,
  `anthropic-version: 2026-10-21`) with the same instruction and payload; the
  result is the input of one strict tool (`record_analysis`) and goes through the
  same decoding and validation. Provenance is
  `anthropic:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1`. Design note:
  `docs/plans/R6-EXT-anthropic-provider.md`.
- Enable providers only through the process environment or an untracked `.env`
  file ([§10.2](#102-configuration)); never place credentials in Git.
- Automatic hybrid routing between the local engine and a hosted provider is not
  implemented; there is no fallback in either direction.

### 3.4 Local rule engine

The local analyzer (milestone 6 replaced an earlier four-branch `switch`) is a
deterministic, explainable rule engine.

It lives entirely in `internal/analyzer` (`assessment.go`). The engine is implementation
detail: the core domain still knows only `AnalysisResult`. It performs no I/O,
no network call, uses no clock and no randomness, so the same entry always
yields byte-identical output.

Read flow:

    Entry
      -> RuleBased.Assess
          -> feature extraction        (lowercased input/context, token count, letters, has-context)
          -> named rule evaluation     (explicit cue rules over input AND context; weak fallbacks only if none fire)
          -> category score aggregation (strongest match + bounded support; taxonomy-order tie-break)
          -> confidence and conflict calculation (heuristic score, top-vs-runner-up margin)
          -> NeedsAI recommendation     (advisory only)
      -> RuleBased.Analyze              (converts the assessment into AnalysisResult)
      -> shared AnalysisResult.Validate (same validation as every analyzer)
      -> immutable analysis storage     (append-only, unchanged)

`Analyze` delegates to `Assess`, so the classification algorithm exists in one
place and the two can never diverge. The structured `LocalAssessment`
(category, heuristic confidence, `NeedsAI`, matched rules in deterministic
order, specific uncertainty reasons) is internal; only the derived
`AnalysisResult` (category, explanation, confidence, uncertainty) is persisted.

Rules are named and weighted. Explicit cue rules (`explicit_translation_request`,
`explicit_pronunciation_request`, `explicit_orthography_request`,
`explicit_morphology_request`, `explicit_grammar_request`,
`explicit_vocabulary_request`, `explicit_pragmatics_request`,
`whole_utterance_comprehension`) match specific ASCII/French/CJK cues and are
strong. Weak fallbacks (`single_token_fallback` → vocabulary,
`multi_token_fallback` → grammar, `no_linguistic_content` → other) apply only
when no explicit rule fires, so token counts never dilute or override a specific
cue. A bare `?` no longer forces `comprehension`. Both input and context are
inspected (context can strengthen or introduce a match); neither is mutated.

Score aggregation is `strongest match + a bounded, capped contribution from
supporting matches`, so ten weak substring hits cannot outweigh one specific
rule. Confidence is a documented **heuristic decision score, not a calibrated
probability**, derived from strength, compatible support, the top-vs-runner-up
margin, presence of context, input length, and whether only fallbacks matched;
all weights and thresholds are named constants.

Key decisions, explicitly:

- `NeedsAI` is **advisory only** — it never triggers an API call in this
  milestone. It is set when confidence is low, only fallbacks matched, top
  categories conflict within a small margin, input is very short with no
  context, no meaningful rule matched, or the category needs semantic judgment
  (`pragmatics`/`discourse`/`mixed`).
- No API call occurs inside `RuleBased`.
- No automatic fallback occurs between providers in either direction.
- No rules are automatically rewritten, and human feedback does not yet update
  weights.
- Provenance is versioned to `rule-based:v2:fr_l2_taxonomy_v1`
  (`rule-based:<ruleset-version>:<taxonomy-version>`) so records from different
  rulesets are distinguishable. Historical analyses are not rewritten and no
  migration is added. The shared taxonomy is unchanged.

This structured assessment is deliberate groundwork for a future hybrid policy
and evaluation loop; the routing/escalation itself is out of scope here.

### 3.5 Human feedback

Human judgment about an analysis is stored as immutable `analysis_feedback`
rows. Each row references exactly one `entry_analyses` row. Feedback is
append-only, so the full history of decisions is preserved, and neither the
original `learning_entries` row nor the `entry_analyses` row is ever modified
when feedback is added. A correction proposes better metadata alongside the
analysis; it does not overwrite it.

Feedback flow:

HTTP request (POST /analyses/{id}/feedback)
    -> transport layer
    -> application FeedbackService
        -> NewFeedbackInput.Validate (reject invalid feedback)
        -> domain FeedbackRepository (verify analysis exists, append record)

Statuses: `accepted`, `corrected`, `rejected`. Validation before storage:
status must be one of the three; when status is `corrected`, at least one of
`corrected_category` or `corrected_explanation` must be present (either or both)
and any present field is length bounded; for `accepted`/`rejected` corrected
content must be absent; `user_note` is optional and bounded. Validation runs in
the application service and again in the SQLite repository (which calls the same
domain validation method before opening a transaction), so invalid input never
reaches the database even if the repository is used directly. Invalid feedback
is rejected with HTTP `422`. A reference to a non-existent analysis returns HTTP
`404`.

Endpoints:

- `POST /analyses/{id}/feedback` — append an immutable feedback record.
- `GET  /analyses/{id}/feedback` — list an analysis's feedback, oldest first.

### 3.6 Effective analysis

An analysis is immutable and its feedback is append-only, so the *current
interpretation* of an analysis is not a stored row — it is derived on demand by
combining the analysis with its latest feedback. It is exposed as a strictly
read-only projection (milestone 5). Nothing new is persisted; no
analysis or feedback record is mutated; no table or migration is added.

Resolution flow:

    HTTP request (GET /analyses/{id}/effective)
        -> transport layer
        -> application EffectiveAnalysisService
            -> domain AnalysisRepository.GetByID       (load the analysis)
            -> domain FeedbackRepository.GetLatestByAnalysis  (load latest feedback only)
            -> domain.ResolveEffective                 (pure function, no I/O)

`ResolveEffective` is a pure domain function over `(analysis, latestFeedback)`;
it holds the resolution rules and performs no I/O and no mutation. The
`EffectiveAnalysis` read-model (`internal/domain/effective.go`) is never stored.
It carries identity (`AnalysisID`, `EntryID`, `Version`), the original values,
the effective values (a pointer so it can be absent), a typed `Resolution`, and
the resolving `FeedbackID` (a pointer so it can be absent).

Only the **latest** feedback decides the outcome. "Latest" is defined
deterministically as the most recent by `created_at`, breaking ties by `id`
(`ORDER BY created_at DESC, id DESC LIMIT 1`), computed in the SQLite layer so no
full history is loaded. `GetLatestByAnalysis` returns `ErrNotFound` when the
analysis does not exist, and `(nil, nil)` when the analysis exists but has no
feedback — distinguishing "missing" from "unreviewed".

Resolution is one of four typed states (`domain.Resolution`):

- **`unreviewed`** — no feedback. Effective values equal the original;
  `FeedbackID` is absent.
- **`accepted`** — latest feedback accepted. Effective values equal the
  original; `FeedbackID` set.
- **`corrected`** — latest feedback corrected. Present corrected fields override
  the original; absent corrected fields retain the original value; `FeedbackID`
  set. Corrected categories are constrained to `fr_l2_taxonomy_v1` at feedback
  validation time.
- **`rejected`** — latest feedback rejected. There is no effective
  interpretation, so the effective values are absent (not copied from the
  original); the original is still reported for reference; `FeedbackID` set.

There is no fallback to older feedback or to a different version: an earlier
accepted or corrected record never resurfaces after a later rejection. Because
the projection is recomputed per request, it always reflects the current
feedback state.

Endpoint:

- `GET /analyses/{id}/effective` — resolve and return the effective analysis. A
  non-numeric id returns `400`; a missing analysis returns `404`; an unexpected
  failure returns `500` with a generic message (internal storage errors are not
  exposed). A `rejected` analysis serializes `"effective": null`.

Corrected-category validation (tightened in milestone 5): when
`corrected_category` is present it is trimmed, lowercased, and rejected unless it
is a `fr_l2_taxonomy_v1` value (reusing `domain.ValidCategory`, so the taxonomy
list is not duplicated). This keeps corrected categories consistent with the
categories analyses themselves must use.

### 3.7 Learning inventory

The read-only **learning inventory** (milestone 7) shows the whole collection at
once. It is a cross-entry projection
that, for each entry, combines its latest analysis and that analysis's latest
feedback into one current row. Like effective-analysis resolution, it is derived
on demand — no new table, no migration, no mutation, and no AI call. It reads *across*
entries rather than operating on one.

Read flow:

    HTTP request (GET /learning-records | /summary | /export)
        -> transport layer            (parse filters/pagination only)
        -> application InventoryService (validate + normalize query, bound limit)
        -> domain InventoryRepository   (single projection query)
            -> SQLite: latest-analysis + latest-feedback via window functions
        -> domain.ResolveEffective      (per row, reused unchanged)

The read model is `domain.LearningRecord`: the original entry fields, nilable
latest-analysis metadata, a `LearningRecordState`, the `original` analysis
values, the `effective` interpretation, and the resolving `feedback_id`. It is
never persisted. State is derived, not stored:

- **`unanalyzed`** — no analysis exists. Analysis metadata, `original`, and
  `effective` are all absent. This is an *inventory* concept and is deliberately
  **not** a `domain.Resolution` value; the other four states map one-to-one onto
  the existing resolutions via `StateFromResolution`.
- **`unreviewed` / `accepted` / `corrected` / `rejected`** — the state of the
  latest analysis under its latest feedback, exactly as
  `domain.ResolveEffective` already defines it. `effective` is absent for
  `rejected` (a rejected analysis has no current interpretation); `original` is
  always preserved.

#### Deterministic latest selection, in one query

All SQL lives in `internal/storage/sqlite`. A single projection built from CTEs
and window functions avoids an N+1 query per entry:

    WITH la AS (  -- latest analysis per entry
      ... ROW_NUMBER() OVER (PARTITION BY entry_id ORDER BY version DESC, id DESC) ...
      WHERE rn = 1
    ),
    lf AS (       -- latest feedback per (latest) analysis
      ... ROW_NUMBER() OVER (PARTITION BY analysis_id ORDER BY created_at DESC, id DESC) ...
      WHERE rn = 1
    ),
    proj AS ( learning_entries LEFT JOIN la LEFT JOIN lf, plus derived state/effective_category )

"Latest" is fully deterministic: analyses by `version DESC, id DESC`, feedback by
`created_at DESC, id DESC` — the same tie-break rule (`id` breaks equal
timestamps) that effective-analysis resolution uses, so an inventory row and the
`/analyses/{id}/effective` endpoint never disagree. Older analysis versions and
superseded feedback contribute nothing, and every entry yields exactly one row.

The projection computes `state` and `effective_category` in SQL so that
filtering and cursor pagination happen in the database — a `LIMIT`ed page is
therefore accurate rather than short after in-memory filtering. The actual
returned values are still resolved in Go through `domain.ResolveEffective`, so
the resolution rules live in exactly one place; the SQL expressions exist only
for correct server-side filtering and aggregation and mirror those rules.

#### Filtering, pagination, and the summary

`LearningRecordQuery` (state, effective category, analyzer, limit,
`before_entry_id`) is validated and normalized in the application service:
`state` and `category` are trimmed/lowercased and checked against the shared
vocabularies; `analyzer` is matched **exactly** (provenance strings are
case-sensitive), never as a substring; a non-positive `before_entry_id` is
rejected. Limit handling is *normalizing, not rejecting*: a non-positive limit
falls back to the default and an over-large one is clamped to the max (50/200 for
the list endpoint, 500/5000 for export). Category filtering uses the **effective**
category, so **rejected and unanalyzed records — which have no effective
category — never match a category filter**. Records are ordered by entry id
descending; `before_entry_id` is a descending cursor, and the list response
returns `next_before_entry_id` (null at the end) instead of a fabricated total.

The summary uses aggregate SQL over the same projection rather than loading every
row. State counts sum to the total and every state key is always present (zero
when none match); `analyzed + unanalyzed == total`; `by_effective_category`
excludes rejected/unanalyzed (NULL effective category); `by_analyzer` counts the
latest analysis's provenance per analyzed entry. Summary maps are assembled
without relying on Go map iteration order, so results are deterministic.

Export streams the same records as JSONL (`application/x-ndjson`), one object per
line with no enclosing array, written incrementally rather than buffered, and
stops on a write/encode failure. It never emits API keys, environment values, or
other internal data, and — like every inventory endpoint — performs no AI call.

### 3.8 Timestamp ordering in SQLite

Persisted timestamps retain their RFC3339Nano representation. SQLite queries that
order timestamps use `COLLATE flh_timestamp_v1`, registered once with the SQLite
Go driver for all subsequently opened connections. The collation parses each
value with Go's RFC3339Nano parser and compares instants without dropping
nanoseconds; equal instants fall through to the query's ID tie-break. This covers
latest feedback (including the inventory window), admission overrides and derived
support, unit judgments and reviewability, and chronological event histories.
Version-based analysis/extraction selection and CURRENT SAME membership authority
are unchanged.

The comparison supports existing variable-width fractions and timezone offsets
without migration, backfill, or mutation of immutable history. Clock rollback
retains chronological semantics rather than insertion-order semantics. Malformed
values sort above valid values so latest-record scanners report their parse errors;
two malformed values use deterministic text ordering. The collation cannot itself
return an error. External database tools must register the collation to execute
these application queries; ordinary database reads and stored schema are unchanged.
Timestamp parsing during sorting may cost more than binary text sorting, and
existing binary timestamp indexes cannot supply the custom ordering directly.

Introduced by FLH-004.

### 3.9 Bilingual explanations (FLH-095)

Generated explanatory text may carry an English and a Simplified Chinese
variant. Only two fields have variants: an analysis **explanation** and a
knowledge-unit **statement**. Category, uncertainty, a unit's canonical label,
French examples, learner text, Concept identity and signatures are unchanged.

- **Storage (migration `012`, additive, no backfill):** `explanation_en`/`_zh` on
  `entry_analyses`, `statement_en`/`_zh` on `knowledge_units`. The existing
  `explanation` and `statement` stay the primary text read by every existing
  consumer (extraction source, admission, retrieval, embedding and search
  representations); for new bilingual rows they equal the English variant.
  NULL variants mean the language was not recorded: all earlier rows, imported
  Capture analyses and fixture units. Rule-based analyses record their English
  text as `en` only.
- **Providers:** the analyzer asks for `explanation` (English) and
  `explanation_zh` in the same request
  (`openai:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1`); the extractor asks
  for `statement` (English) and `statement_zh` per unit
  (`openai:<model>:knowledge_extraction_v2`). A missing or blank Chinese field
  is invalid output (`422`), never stored as English-only. No translation call
  is ever made, including when a reader switches language.
- **Human feedback** (`analysis_feedback`, migration `012`):
  `reviewed_explanation_languages` records the explanation languages shown when
  the decision was made, and must name languages stored on that analysis;
  `corrected_explanation_en`/`_zh` are per-language corrections. The
  language-unspecified `corrected_explanation` still works and is never
  combined with them. Per-language corrections require an analysis with at
  least one recorded variant: on an analysis with none (rows before `012`,
  Capture imports) they are refused with `422` inside the feedback transaction
  and nothing is stored, because the original's language is unknown and is
  never inferred from a correction. There only `corrected_explanation` applies.
  On a language-recorded analysis either language may be corrected (for
  example a Chinese correction of an English-only rule-based analysis).
- **Effective explanation per language** (derived on read, never stored):

  | Basis | When |
  | --- | --- |
  | `corrected` | a person supplied text in that language |
  | `reviewed` | accepted (or only the category corrected) while that language was shown |
  | `not_reviewed` | feedback exists, but that language was not shown |
  | `outdated` | the explanation was corrected in another or an unspecified language; the generated text is kept but may no longer match |
  | `unreviewed` | no feedback |
  | `unavailable` | no text stored in that language |

  A rejected analysis has no effective explanation in any language. The
  language-independent `effective.explanation` is the person's corrected text
  in any language (unspecified, then English, then Chinese), else the original;
  the extraction source keeps reading it.
- **Workbench:** a separate **Explanation language** preference (Both stored
  languages / English / 中文, `localStorage` key `flh.explanation-language.v1`,
  default Both) chooses which stored variants are shown. It is independent of
  the UI language and is read-only. A missing variant is stated, never filled
  with the other language; text without a recorded language is labelled so.

### 3.10 Earlier-question lookup (FLH-158)

`GET /prior-questions?q=` answers "have I asked this before?" from the question
form. `application.PriorQuestionService` has read-only dependencies and stores
nothing, the query included; it calls no provider.

- **Searched:** `original_input` and `original_context` of every entry, never
  analyses, units or Concept names. This is separate from the inventory's
  substring filter ([§3.7](#37-learning-inventory)) and from the Knowledge
  Library ([§9.1](#91-search-contract-and-limitations)).
- **Terms:** the library tokenizer (accents and case ignored, one-character
  tokens dropped), after splitting Chinese text from adjacent Latin text and
  writing « œ » and « æ » as "oe" and "ae" (this lookup only; the library
  tokenizer is unchanged). An unbroken run of Chinese characters becomes its
  pairs of adjacent characters (a two-character run is itself): there is no word
  segmentation. At most 32 distinct terms of a query of at most 500 characters;
  when there are more, French and English words are taken first, then Chinese
  pairs that are not weak, then weak ones.
- **Weak terms** never list a record by themselves, unless the query has no
  other term. In French and English they are a fixed list of function and
  question words, "expliquer" and "explain" included, which also match whole
  words only. In Chinese a pair of the query is weak when it shares a character
  with one of these phrases where it stands in the query (in « 为什么用现在时 »:
  为什, 什么 and 么用):

  ```text prior-questions-weak-chinese
  为什么 为啥 为何 什么 什么是 是什么 怎么 怎样 如何 是否 是不是 有没有 能不能 不能 不用
  可不可以 可以 应该 需要 要用 区别 不同 意思 用法 时候 后面 前面 还是 或者
  这里 这个 这句 这样 那里 那个 那样 哪里 哪个 哪些 一个 一下 句子 句话 单词
  法语 中文 请问 问一下 解释 说明 表示 正确 对不对 帮我 我想 想问 不懂
  的 吗 呢 啊 吧 呀
  ```

- **Matching:** a French or English term matches the start of a word; a
  two-character one must equal a word; a Chinese pair matches inside a run of
  Chinese text.
- **Order**, each key breaking ties of the one before: the same question (the
  record's question equals the query once case, accents, ligatures, punctuation
  and spacing are ignored); a higher score over the other (not weak) terms,
  where a word counts as one and so does a Chinese run with all of its pairs (a
  run found in part counts in proportion), so a long Chinese sentence does not
  outvote the French word it asks about; a higher score in the question itself;
  more Chinese runs found unbroken; more terms found as whole words; rarer terms
  (sum of 1 / records holding each); more weak terms; newer record. At most 10
  results, with the total.
- **Each result** carries the stored words, the latest analysis resolved with its
  latest feedback by `domain.ResolveEffective` (as the inventory does), and the
  Concepts in which units of the entry's CURRENT extraction hold CURRENT SAME
  membership.
- **Cost:** there is no index; each request reads and tokenizes every entry,
  which is intended for a personal store.

Limitations: no stemming, synonyms, typo tolerance, Chinese word segmentation or
semantic matching. A Chinese pair can straddle two words, so a record can be
listed for one shared pair that means nothing (it counts only for its share of
the run, but it can still come first when nothing better is found or on a tie),
and a rewording that shares no pair is missed. The weak phrases are simplified Chinese, and a
real word holding one is weak too (« 目的 » holds 的). A question whose subject
is itself made of weak French words, « pour ou par », is outranked or left out
when the question also holds another word. An explanation corrected on an older
analysis version is not shown once a newer version exists, as everywhere else.

## 4. Capture import and the capture CLI

### 4.1 `learning_capture_v1` import

Capture import (milestone 8) brings learning from an external French discussion
(for example in ChatGPT) into the system: `POST /captures` accepts
 a versioned `learning_capture_v1` document and turns it
into a normal learning entry plus, optionally, a version-1 analysis. It is a
deliberate, narrow contract — **not** a chatbot. The backend makes **no AI
call**, never contacts ChatGPT or any model, never scrapes or stores a
conversation transcript, and parses no HTML or Markdown. It ingests only the
structured fields the client sends.

Import flow:

    HTTP request (POST /captures)
        -> transport layer            (strict JSON decode; reject unknown/trailing fields)
        -> application CaptureService
            -> NewLearningCaptureInput.Validate  (schema version, capture id, source,
                                                   entry data + analysis via REUSED validation)
            -> ImportedAnalysisProvenance(source) (server-constructed provenance, one place)
            -> CaptureFingerprint(prepared)       (deterministic content hash)
            -> domain CaptureRepository.Create
        -> SQLite: single transaction
             check capture_id -> insert entry -> (insert version-1 analysis) -> insert receipt -> commit

    HTTP request (GET /captures/{capture_id})
        -> transport layer            (router URL-decodes the id)
        -> application CaptureService.GetCapture (validate/normalize id)
            -> domain CaptureRepository.GetByCaptureID

#### What the client may and may not supply

The public contract is content-only. The client supplies `schema_version`,
`capture_id`, `source`, `original_input`, `original_context`, optional `analysis`
(category/explanation/confidence/uncertainty), and optional `discussion_summary`.
It never supplies database ids, analysis version, timestamps, analyzer
provenance, feedback status, or effective resolution — those are all derived by
the server. Strict decoding (`DisallowUnknownFields` plus a trailing-token check)
rejects unknown fields at the top level and inside `analysis`, and rejects a
second JSON object after the first.

Mistake Notebook v1 adds one optional field, `source_ref`: the exact stored
item a record is saved from ([§4.8](#48-mistake-notebook-v1)). It is checked
against stored data, stored in the same transaction as the receipt, and is
part of the fingerprint only when present. Captures without it, including
every earlier one, behave and fingerprint exactly as before.

`schema_version` must be exactly `learning_capture_v1` (a single domain constant,
not scattered string literals); any other value is a validation error. `source`
is a typed vocabulary (`chatgpt-web`, `manual`); an unknown source is rejected,
and there is no free-form source. Crucially, **source is descriptive metadata and
does not confer trust** — it never changes how the capture is validated or
stored.

#### Reuse, not a second taxonomy

The capture domain does not introduce a parallel validator or category system. An
imported `analysis` is carried as `ImportedAnalysisInput`, converted to the
existing `domain.AnalysisResult`, and validated by the **same**
`AnalysisResult.Validate` every analyzer already uses — so the `fr_l2_taxonomy_v1`
taxonomy and all bounds are enforced in exactly one place. Entry input and
context reuse the existing entry validation. If a present analysis is invalid,
the whole capture fails and nothing is stored.

Analyzer provenance for an imported analysis is server-constructed as
`imported:<source>:learning_capture_v1` (e.g.
`imported:chatgpt-web:learning_capture_v1`) by a single domain function, never
supplied by the client. The imported analysis is stored as an ordinary version-1
row through the existing `entry_analyses` shape, so it is not special-cased
anywhere downstream — later analyses of the same entry continue at version 2, 3,
… and list, feedback, effective-resolution, and inventory all treat it as any
other analysis.

#### Persistence: one receipt table, one transaction

Migration `004_create_learning_captures.sql` adds a `learning_captures` receipt
table: `capture_id` (UNIQUE — the idempotency key), `entry_id` (UNIQUE, FK to
`learning_entries` `ON DELETE RESTRICT`), nullable `analysis_id` (UNIQUE, FK to
`entry_analyses`), `source`, `schema_version`, `discussion_summary`,
`content_fingerprint`, and `created_at` (RFC3339 text, matching the existing
convention). It deliberately does **not** duplicate the original input, context,
category, or explanation — those live in their own tables and the receipt only
references them. The migration is additive and idempotent
(`CREATE TABLE IF NOT EXISTS`), so applying it to a milestone-7 database leaves
existing rows untouched (verified by `TestMigration_UpgradeFromPreM8`).

Creation is atomic in a single SQLite transaction: check whether the `capture_id`
already exists, insert the entry, insert the version-1 analysis if one is present
(with server provenance), insert the receipt, and commit. Any failure rolls the
whole transaction back, so a partial import can never persist (verified by
forcing failures at the analysis and receipt steps). All capture SQL lives in
`internal/storage/sqlite`; the domain exposes only a narrow
`CaptureRepository{Create, GetByCaptureID}` interface, and the SQLite-specific
uniqueness error is translated to a domain `ErrConflict` before leaving the
package.

#### Idempotency by content fingerprint

Idempotency is keyed on `capture_id` and decided by a deterministic SHA-256
**content fingerprint** computed over the *normalized* capture content — schema
version, capture id, source, normalized input/context/summary, whether an
analysis is present, and the normalized analysis fields. It is computed with
stdlib crypto only, uses length-prefixed field encoding so field boundaries can't
collide, and deliberately excludes ids, timestamps, and raw JSON bytes, so
whitespace or key ordering never affects the decision. The fingerprint never
leaves the storage layer except as an equality decision and is never logged or
returned to clients.

- New `capture_id` → insert, `Created=true` (HTTP `201`).
- Same `capture_id`, same fingerprint → return the existing result,
  `Created=false`, no new rows (HTTP `200`).
- Same `capture_id`, different fingerprint → `domain.ErrConflict`, existing
  capture untouched (HTTP `409`).

Concurrency does not rely on the read alone: the `capture_id` UNIQUE constraint
is the source of truth. If a concurrent writer wins the race between the
in-transaction existence check and the receipt insert, the insert fails on the
constraint; the repository rolls back and re-resolves against the now-committed
row, returning a replay or a conflict. Concurrent identical submissions therefore
yield exactly one entry, and concurrent conflicting ones yield one entry and one
conflict (both verified).

#### Result, lookup, and status mapping

`LearningCaptureResult{CaptureID, EntryID, AnalysisID *int64, Created bool}` is
the creation result; `analysis_id` serializes as explicit JSON `null` when the
capture carried no analysis. `GET /captures/{capture_id}` returns metadata and
references only (capture id, schema version, source, entry id, analysis id,
discussion summary, created-at) — never the fingerprint, and never a duplicate of
the full entry/analysis content, which is fetched through the existing endpoints.

The transport layer maps outcomes to status codes: `201` new, `200` exact replay,
`400` invalid/unknown-field/trailing JSON and malformed lookup id, `422`
unsupported schema and invalid content, `409` changed content, `404` missing
lookup, `500` unexpected storage failure. Errors use the shared `{"error":"..."}`
shape with concise messages that never expose SQL, the fingerprint, API keys,
environment variables, internal error chains, or authorization headers.

#### Guarantees

- No AI call, no external request, no conversation scraping, no transcript
  storage — the backend is not a chatbot and never becomes one here.
- Original learning input and context are preserved verbatim as a normal entry;
  imported analyses are separate, versioned metadata, exactly like every other
  analysis.
- Imports are idempotent and safe to retry; a differing resubmission conflicts
  rather than overwriting.
- Every write is atomic; a partial import never persists.
- The migration is additive and safe for existing databases.
- Validation, taxonomy, provenance format, and effective resolution each live in
  a single place and are reused, not reimplemented.

### 4.2 Capture CLI

The capture CLI (milestone 9) is a small external client for the
`POST /captures` contract. It is purely a transport adapter that turns a prepared
`learning_capture_v1` document into an HTTP request against the existing
endpoint:

    external learning_capture_v1 JSON (file or stdin)
        -> cmd/capture            (flags, input selection, exit code)
        -> internal/captureclient (POST {baseURL}/captures, decode result)
        -> existing server: HTTP transport -> application -> domain -> SQLite
        -> learning inventory

The client deliberately enters through the same public HTTP API an external tool
would use. It does **not** import the SQLite repository or the application
service, so milestone 9 genuinely exercises the real
`external client -> HTTP -> storage` path rather than shortcutting it.

#### Layering

`cmd/capture/main.go` is intentionally thin: it parses flags, chooses the input
source (file or stdin), resolves the backend URL, builds the client, invokes it,
prints a stable summary, and sets the process exit code. All testable behavior
lives in `internal/captureclient`, which is unit-tested against an
`httptest.Server` and integration-tested against the real handler and a real
temporary SQLite database. This keeps the CLI's own logic trivial and the HTTP
behavior fully covered, and it means the capture client is **not** a second
application layer — it is a client of the one that already exists.

#### The client does not duplicate domain rules

The server owns every capture rule: schema version, source vocabulary, entry
validation, `fr_l2_taxonomy_v1`, analysis validation, SHA-256 fingerprinting,
idempotency, and conflict detection. The client reimplements none of them. It
sends the caller's payload byte-for-byte — it never rewrites `original_input`,
normalizes content, generates an analysis, reclassifies a category, adjusts
confidence, rewrites `discussion_summary`, or computes a fingerprint. The only
checks it makes are transport-level: the payload is non-empty, the base URL is a
valid absolute HTTP(S) URL, and the response decodes into the expected shape. The
server decides whether a non-empty payload is actually valid.

#### Response mapping

The client mirrors the server's existing outcomes onto typed results and errors:

- `201` / `200` → a decoded `Result{CaptureID, EntryID, AnalysisID, Created}`.
  `Created` distinguishes a new capture from an idempotent replay; a replay is a
  success, not an error, so the CLI exits `0`.
- non-2xx → an `*APIError{StatusCode, Message}` carrying the server's safe public
  message from the shared `{"error":"..."}` body. `409` conflict is surfaced via
  `APIError.IsConflict()`; `400`/`422`/`500` propagate their status and message.

#### Safety properties

- **Standard library only.** `net/http`, `context`, `encoding/json`, `io` — no
  new dependency for a single POST client, and `go.mod` is unchanged.
- **No leakage.** Errors contain only the status code and the server's own
  message. The learning payload (`original_input`, `original_context`,
  `discussion_summary`), credentials, authorization headers, and environment
  values are never folded into an error, even on a network or decode failure.
- **Bounded reads.** The request payload is capped when read from file/stdin, and
  error/response bodies are read through a bounded `io.LimitReader`, so a large
  or hostile response cannot make the client buffer without limit. The error
  message is decoded from the leading JSON object, so a truncated or
  junk-suffixed body still yields the intended message.
- **No retries, no fallback, no AI.** A single request per invocation (per file
  in batch mode) with a bounded timeout and request context (cancelled on
  SIGINT/SIGTERM); no automatic retry, no provider fallback, and no model call
  anywhere in the path.

#### Batch mode

`capture -batch FILE...` sends an explicit list of at most 100
`learning_capture_v1` files, each as its own unchanged `POST /captures`, one at a
time, in byte-wise path order. The orchestration lives in
`internal/captureclient/batch.go` (`PlanBatch`, `PreviewBatch`,
`Client.RunBatch`) and reuses `Client.Import`; there is no new route, schema,
migration or server-side behaviour, and the server's receipt remains the only
idempotency authority.

- **Local checks** (client): 1–100 files, no file listed twice (by path or by
  identity); each file exists, is a regular readable file, is at most 1 MiB and
  is not blank. A file that fails is reported `invalid` (checked `local`) and not
  sent; the other files are still processed. Everything else — JSON shape,
  fields, schema version, capture-id format, source, entry and analysis
  validation, taxonomy, created/replayed/conflict — is decided only by the server.
- **Outcomes:** `201` created, `200` replayed, `409` conflict, `400`/`422`
  invalid. Any other status, a lost or unreadable response, a timeout or an
  interruption while waiting is `unconfirmed` (it may or may not be stored). A
  connection that could not be opened, and every file after an interruption or
  after 3 files in a row without a server response, is `not_attempted`.
- **Recovery is a rerun, never a retry.** Rerunning the same unchanged files lets
  the server's receipt (fingerprint per `capture_id`) report a committed capture
  as `replayed` and an uncommitted one as `created`, so no duplicate can result.
- **`-batch -preview`** runs only the local checks and makes no HTTP request.
- **Exit status:** `0` all created/replayed (preview: all ready); `1` some
  conflict or invalid; `3` some unconfirmed or not attempted; `2` refused before
  any file was read or sent. The single-file mode keeps `0`/`1`.
- **Reports** list position, outcome, path, a `capture_id` label (shown only when
  it is a portable identifier), who decided, the HTTP status and entry/analysis
  ids. They never include learner text or request bodies; a server message that
  repeats request content is withheld.

#### Configuration

The backend URL is resolved with the precedence `-url` flag → `FRENCH_HUB_URL`
→ `http://localhost:8080`. This mirrors the server's environment-first
convention without adding a configuration framework or reading `.env` files, in
keeping with the project's dependency and configuration discipline.

Against a server with sign-in on (`FLH_AUTH_MODE=session`), the CLI sends the
bearer token from the file named by `FRENCH_HUB_TOKEN_FILE`
(`internal/clientauth`; a path, never the token itself, in a file that group and
others cannot read). Without the variable nothing changes.

### 4.3 Listening lessons (Exam Listening Lesson v1)

A private workbench section for exam-style listening practice. It is source
material plus an optional generated exercise; it is not a capture, and it feeds
the learning workflow only through §4.1.

- **Material** (`listening_materials`, migration `014`; source kinds since
  `021`): a YouTube video link and a title, or an authored script (below).
  `ParseYouTubeURL` accepts `youtube.com` / `www.` / `m.`
  (`/watch?v=`, `/shorts/`, `/embed/`, `/live/`) and `youtu.be`, refuses other
  hosts, credentials and ports, and stores the canonical
  `https://www.youtube.com/watch?v=<id>`. The server never fetches the link,
  downloads media or reads captions.
- **Transcript** (`listening_transcripts`): versions of a learner-supplied French
  transcript, one segment per non-empty line, at most 200 lines, 12,000 bytes and
  500 characters per line. A line may start with the source's own timestamp
  (`[01:23]`, `1:02:03`); either every line has one, non-decreasing, or none
  has. A material without a transcript is a valid, saved state ("waiting for a
  transcript").
- **Exercise** (`listening_exercises`): one explicit request
  (`POST /listening/materials/{id}/exercises`) sends the title and the numbered
  segments (never the timestamps) to the opt-in generator
  (`LISTENING_PROVIDER=openai`, reusing `OPENAI_*`; the suggester's Responses API
  discipline: strict schema, `store:false`, no tools, 64 KiB response bound,
  secret-safe errors). `ValidateListeningExercise` then checks the output
  against that exact transcript:
  - 2–4 items: one `main_idea`, at least one `detail`, at most one `inference`;
  - each item has a French question and expected answer, English and Chinese
    rationale, and cites 1–3 existing segments;
  - 1–6 vocabulary or grammar annotations, each citing one segment with an
    excerpt that occurs verbatim in it;
  - no clock time in generated text unless the transcript text contains it;
  - unknown fields are refused.
  A success stores the validated content with `openai:<model>:listening_exercise_v1`
  provenance. A timeout, provider failure or invalid output stores a `failed`
  row with a non-secret code and leaves the material and transcript untouched.
  There is no retry and no background call. Disabled answers `503` and stores
  nothing; no transcript answers `409` without a provider call. Every
  preparation, explicit or made by a Daily Listening pull, goes through one path
  that first records an attempt (`listening_preparations`, migration `015`;
  see [§4.4](#44-daily-listening-pull-prepare-notify)), so a timeout or lost
  response leaves an `unknown` attempt; the explicit request takes an optional
  `Idempotency-Key` and needs `confirm_unknown_retry` after an unknown outcome.
- **Authored scripts** (migration `021`): the 12 written listening scripts of the
  synthetic, unreviewed FLH reading/listening workbook, embedded as
  `internal/listening/pack/listening_scripts_v1.json`
  (`flh_listening_script_pack_v1`, generated by `tools/workbooks`; `check` fails
  when it is stale) and validated at startup by `ParseListeningScriptPack`.
  `POST /listening/scripts/{id}` imports one in a single transaction and without
  a model call: a material with `source_kind = 'authored_script'`, a unique
  `pack_script_id` and **no** `video_id` or `source_url` (a table CHECK makes a
  link on a script, or a link-less YouTube row, impossible); the lines as
  transcript version 1, each with its `speaker` and no timestamp; and the
  authored exercise (`authored:flh_listening_script_pack_v1`).
  `ValidateAuthoredListeningExercise` keeps the generated rules for kinds and
  segment references and adds, per item: a unique ID; 1–3 evidence excerpts
  that each occur exactly once in a cited line; for single choice, 2–5 distinct
  `choices` with the `expected_answer` exactly once and a `wrong_answers` reason
  for every other choice; for a short answer, at most 4
  `accepted_alternatives`. It allows up to 12 items, several inference items and
  no annotation, and it does not apply the clock-time rule: a script has no
  playback, so "11:30" in an explanation is a time of day the script says in
  words. Script lines may not start with a time, and the pack format has no
  link, audio or timestamp field (unknown fields are refused). Generated content
  may not carry the authored-only fields. Importing again replays (`200`) and
  writes nothing; different content for an imported script is `409
  script_conflict` and writes nothing. A script takes no learner transcript
  (`409 authored_script`). A script is never a playlist item, so pulls neither
  match, prepare nor announce it.
- **A script's exercise is fixed content.** `POST
  /listening/materials/{id}/exercises` on an authored script is `409
  {code: "authored_script"}` before any attempt is recorded: no provider call,
  nothing stored, whether or not a generator is configured and with or without
  an `Idempotency-Key` (pulls never reach a script: it is never a playlist
  item). The lesson read names the exercise to show as `current_exercise_id`
  (`domain.CurrentListeningExercise`): the newest completed exercise on the
  latest transcript, and for a script only its authored exercise. A generated
  row stored on a script by the earlier contract (which accepted the call) stays
  stored, append-only, but is never current; import still replays. YouTube
  lessons are unchanged: the newest completed exercise is current. Pinned by
  `TestListeningScripts_ModelPreparationNeverDisplacesTheAuthoredExercise`.
- **Pack corrections, revisions and explicit updates:** stored revisions are
  immutable. Revision *N* of an imported script is its transcript version *N*
  (the lines, no timestamps) with the authored exercise stored on it; import
  creates revision 1, and the lesson shows the current (latest) revision. No
  migration: revisions use the existing transcript and exercise tables. A
  revision's `fingerprint` is `sha256:` over its lines and its exercise as the
  workbench reads them (decoded into the domain types, re-encoded, then as
  canonical JSON with sorted keys), joined by a newline; it is the same
  equality the import comparison uses. Stored JSON that the types do not carry
  (a key another build wrote, an empty list the encoder omits) therefore never
  makes an unchanged script look updated, previews as an empty change, or
  appends a revision. When a later pack corrects a script (for example the
  2026-11-11 evidence audit):
  - **Nothing changes silently.** The lesson keeps its stored wording, stays
    listed as imported and keeps opening. Reads compare it with the pack:
    `script_revision.pack_status` is `up_to_date`, `update_available`,
    `title_changed` (a material's title is fixed, so no update is offered) or
    `not_in_pack`. Importing again is `200` only when the current revision has
    the pack's content and title; otherwise `409 script_conflict`, naming the
    lesson (`material_id`, `current_revision`, `pack_status`), writes nothing.
  - **Preview, then confirm.** `GET /listening/materials/{id}/script-update`
    lists what differs (lines aligned by content: a removed or added line is
    listed once, unchanged lines it renumbers are `lines_renumbered`, a changed
    line names `before_line` and `after_line`; questions by item ID with the
    changed fields; annotations) and the `pack_fingerprint`. If the lesson was
    already updated elsewhere, the workbench says so and keeps the page and its
    unsaved answers until the learner shows the current lesson. Only `POST` of
    the same path with `{from_revision, pack_fingerprint}` writes: it appends
    revision *N+1* (the next transcript version and its authored exercise) in
    one transaction under the write lock, never changing an earlier revision.
    If the current revision already has the pack's content, it writes nothing
    and replays (`200`, `Idempotency-Replayed`): a repeated or concurrent
    confirmation, or a resend after a lost response, adds one revision at most.
    If the pack's fingerprint differs from the confirmed one, or the lesson is
    no longer at `from_revision`, it is `409 stale_preview` with a fresh
    preview and writes nothing. The workbench never updates on load; the
    learner opens the preview and confirms it.
  - **Previous practice stays where it was.** A Mistake Notebook record names
    one exercise and item, so it keeps resolving to the revision the learner
    saw (question, reference, explanation, attempt, transcript version), with
    `latest_version` naming the newer revision. `GET
    /listening/materials/{id}/revisions/{n}` reads any revision's lines and
    exercise; opening an earlier item from the Notebook shows that revision.
    A new record saves against the current revision's exercise (a different
    record from the same question on an earlier revision).
  - A script imported after a correction gets the corrected wording as
    revision 1. YouTube lessons have no revisions (`script_revision: null`;
    the revision routes answer `409 not_authored_script`).
  Pinned by `TestListeningScriptRevisions_*` and
  `TestListeningScripts_EarlierImportKeepsItsContentAfterAPackCorrection`.
- **Revision studio** (workbench, behind "Revision history" on a script lesson):
  - `GET …/revisions` lists every revision with what belongs to it: its lines
    (transcript), its questions and authored key (exercise, generator), its
    audio (always `none`), and the notebook records saved from its exercise
    (`linked_records`, null without a notebook).
  - `GET …/revision-compare?from=&to=` returns every line in order
    (`AlignListeningBlocks`, the same alignment as the update preview), with
    word edits (`DiffWords`) on changed lines. The edits rebuild both sides
    exactly, so line breaks, guillemets and non-breaking spaces are never
    normalized. Unchanged lines can be folded; the revision pair stays named.
  - **Restore** is previewed (`GET …/restore?revision=N`: the effects, and the
    records on the current revision), then confirmed (`POST …/restore`
    `{from_revision, revision, fingerprint}`). The confirm appends N's content
    as the next revision through `ReviseAuthoredScript`, so a resend replays
    and a confirmation made against an older current revision is
    `409 stale_preview` with a fresh preview. History is never rewritten, and
    records keep their exercise. Afterwards `pack_status` reports any
    difference from the pack, as usual.
  - Pinned by `TestRevisionStudio_*`, `TestDiffWords_*`,
    `TestAlignListeningBlocks_*` and `RevisionStudio.test.tsx`.
- **Workbench:** the script catalogue lists **Imported (N)** and **Available to
  import (N)** separately, after the learner's own material. A script lesson is
  tagged "Script only · no audio" with a no-audio note and no video link. It
  offers the choices and can show the script, never the key, to the person
  reading it aloud. Answers, evidence and notes stay hidden until "Reveal
  answers and evidence". The page counts answered (then self-checked)
  questions on the page only. After reveal, an answer overview at the top of
  the exercise (focused) lists every question with the learner's answer beside
  the reference: a chosen option reads "Same as the reference" or "Different
  from the reference" (exact comparison with the authored answer); a typed
  short answer is left for the learner to compare and to mark "I got it" / "I
  missed it" in its row (the same page-only self-check as under the question,
  shared with it); nothing is totalled, sent or stored. Each row links to its question, and each revealed question links
  back. Opening a saved item from the Mistake Notebook brings that question to
  the top of the screen, including after a reload. It ends with navigation
  back to the list and to the next workbook script in pack order, which imports
  it on that explicit click. A lesson whose pack status is `update_available`
  shows a notice (never an update button on load); "Review the changes" reads
  the preview (lines and questions that differ, with the exact before/after
  behind a disclosure because it shows the key), and only its confirm button
  writes; a lost response offers the same confirmation again, a stale preview
  is replaced by the fresh one. A Mistake Notebook item from an earlier
  revision opens that revision above the current one, with the item marked.
- **Migration `021`** rebuilds `listening_materials` (SQLite cannot relax
  `NOT NULL`) inside its transaction with foreign keys on: the parent rows are
  re-inserted after the rebuilt table takes the old name, which settles the
  deferred foreign-key counts of transcripts, exercises, playlist items and
  preparations before commit. IDs and the `AUTOINCREMENT` high-water mark are
  kept; existing rows become `youtube`. Migrations `018`–`020` add Speaking,
  the Mistake Notebook and the Mock Exam
  ([§11](#11-persistence-migrations-and-recovery)).
- **Missed point:** the workbench posts a normal `learning_capture_v1` with
  `source: manual` (§4.1), only on an explicit "Save learning record". The
  learner's text is `original_input`; the title, the source (the video link at
  the source time when one exists, or `Source: authored script, no audio or
  video (<pack_script_id>)`), the question and the cited excerpts (with the
  speaker for a script) are `original_context`. Nothing becomes a Concept,
  annotation, admission or mastery record. When no response arrives, the
  question and Cancel are locked: the only action is to resend the identical
  record under the same capture ID, which the server replays (`200`). An
  edited resend would conflict (`409`) although the record exists.
- **French accent bar** (workbench build only; `web/src/components/AccentBar.tsx`):
  a toolbar of é è ê ë à â ç î ï ô û ù ü œ æ « » ’ with a capitals key, under
  the dictation answer, the Writing editor, the question field of **Add a
  learning question**, the Speaking transcript editor and "better wording" box,
  the two Notebook Practice boxes (draft question and answer) and the
  learning-record search box. It inserts at the cursor or over the selection (at
  the end of a field that never had focus) through the field owner's change
  handler, keeps the field's length limit, and does nothing for a disabled or
  read-only field. While an input method is composing it inserts nothing either,
  but shows a status line asking the learner to finish the word first; the line
  goes when composition ends. It is one Tab stop with arrow-key
  movement. It sends and stores nothing. A browser's own Undo may not undo an
  inserted character (the field's value is set by the page).
- **Local read-aloud and dictation** (FLH-157, browser only: no route, table,
  setting or provider). A lesson with a transcript hands its lines, cut into
  sentences (`splitSentences`), to the browser's speech synthesis
  (`web/src/speech/frenchVoice.ts`):
  - only a voice whose `lang` is French and whose `localService` is `true`,
    `fr-FR` first; every utterance names its voice, and with no such voice
    `speak` is never called (the default voice may be an online one, which would
    send the text to the browser's maker). `localService` is the browser's own
    claim and cannot be verified;
  - playback starts only on a click, one utterance per sentence, at a normal or
    slow rate; with two or more voices the script's speakers take turns and
    speaker names are not read. It is cancelled on Stop, when the lesson is left,
    when reading the lesson again fails or brings another transcript, when the
    section is hidden (the view stays mounted) and on `pagehide`; closing
    dictation or picking another sentence stops that sentence only; a playback
    error is shown;
  - reading the whole transcript shows none of it. Sentence dictation (closed
    until opened, with a warning) shows a sentence only after **Check**, with
    differences from the pure `compareDictation`
    (`web/src/pages/dictation/diagnose.ts`): a word alignment that allows
    several words against one, each difference named as the first fitting hint
    of number or hour writing, sound-alike pair, apostrophe/hyphen/joining,
    accent, abbreviation or ordinal writing (a fixed list: *Mme*/*madame*,
    *3e*/*troisième*; an « -ième » value is not checked), -é/-er family, possibly silent ending, close spelling, other,
    missing or extra word. The hints are heuristics; there is no score;
  - keys, handled only inside the open dictation: Ctrl+Enter or ⌘+Enter in the
    answer is **Check**; Alt+↓ / Alt+↑ go to the next or previous sentence; Esc
    stops the dictation sentence being played (never the whole-text reading);
    Ctrl+Shift+Enter or ⌘+Shift+Enter switches **Only sentences that showed
    differences**. No shortcut starts playback (a focused play button still
    takes Enter or Space, as a click). Shortcuts are ignored while an input
    method is composing, when auto-repeated, in the sentence list and in the
    record form; the page and `aria-keyshortcuts` name them;
  - **Only sentences that showed differences** lists the sentences whose last
    check showed a difference (a sentence stays listed through **Try this
    sentence again** until a check matches, and the one on screen stays until
    left). It is part of the lesson's page memory, shows no count and stores
    nothing;
  - typed text stays in component state: no request and no browser storage. The
    one write is an explicit **Save learning record** after a difference: a
    `learning_capture_v1` with `source: manual`, the learner's note as
    `original_input`, the lesson, source, transcript version, line and sentence
    (and the typed text only if ticked) as `original_context`, and no
    `source_ref` (no source type names a transcript line), so it appears in
    Learning Records, not the Mistake Notebook. A resend after a lost response
    reuses the capture ID while the lesson stays open;
  - the lesson screen holds the dictation (per transcript) and the two
    speakers (`usePracticeMemory`), so reading the lesson again (after a
    preparation, a notification or a retry) keeps the typed text, the save
    form with its capture ID and a reading in progress. A failed read or
    another transcript stops playback. Leaving the lesson or reloading the page
    forgets the dictation; a script update or restore brings another transcript,
    so its preview says when dictation work would leave the page;
  - no audio is recorded, produced as a file, stored or uploaded. The code is
    part of the workbench build only (`DemoBuild.test.ts`). Pinned by
    `frenchVoice.test.ts`, `diagnose.test.ts` and `Dictation.test.tsx` with a
    fake speech engine; real voices have not been verified by these tests.
  - **Corrected sentences** (browser only: no route, table or setting). The same
    local voice is offered as "Listen / Stop" (`web/src/speech/SayButton.tsx`,
    on `useFrenchVoices` and `useSpeaker`) beside the corrected sentence of a
    Mistake Notebook item (the `Reference` block, so also in a retry card and
    in practice) and beside a Writing correction's suggested wording. The
    button exists only where that sentence is already on screen: a retry card
    or correction shows none before Reveal / "Show suggested wording", and the
    button's accessible name contains the sentence. The learner's own attempt
    or quote is never read. One sentence plays at a time across the page;
    starting another, pressing Stop, moving to the next card, hiding the
    section or leaving the page stops it. With no local French voice, or no
    speech synthesis, the existing `dictation.noVoice` / `dictation.unsupported`
    text appears instead of the button. That text is shown once per page, by
    the first unavailable button that is on screen (a hidden section does not
    count; when it leaves, the next takes over); the other buttons render
    nothing, so a long list is not repeated with the paragraph. Pinned by
    `SayButton.test.tsx` (fake engine; real voices not verified).
  - **Saved words and their sentences** (browser only; the same `SayButton`,
    `kind="word"` names a word instead of a sentence). Vocabulary offers
    Listen / Stop beside each saved word and each example sentence; the Reading
    page offers it only inside the opened detail of a marked saved word (never
    beside the passage, the questions or the evidence). The cloze round has no
    button, and nothing that names the sentence, before Check; after Check the
    whole original sentence can be heard. Starting a round, leaving it, closing
    a detail or leaving the page stops the reading. Nothing is sent or stored.
    Pinned by `VocabularyCloze.test.tsx` and `ReadingSavedWords.test.tsx`.
- **Transcript from a subtitle file or a pasted panel** (browser only: no route,
  table or setting). `web/src/pages/listening/subtitleFile.ts` turns SRT,
  WebVTT or the text of YouTube's transcript panel into `[mm:ss] text` lines
  (`[h:mm:ss]` from one hour on) in the transcript box of a new or waiting
  lesson; the server's `ParseTranscript` stays the authority:
  - formatting tags are removed and entities decoded; leading lines of a
    caption that repeat the closing lines of the caption before it, when that
    one touches or overlaps it (rolling captions), are written once. A caption
    whose lines are all repeats is dropped in WebVTT, but in SRT only when it
    lasts half a second or less: a longer one is kept (two speakers saying the
    same word back to back). Pasted panel text has no end times and is not
    de-duplicated; a caption that starts after the previous one ended is never
    taken for a repeat;
  - text that cannot be placed under a time, a time that goes backwards and
    text that is not readable are refused with nothing changed; a file over
    1 MB is not read;
  - over 200 lines, 12,000 bytes or 500 characters in a segment, the page says
    by how much and cuts nothing; only on request are neighbouring lines joined
    to fit 200.
- **Mark my saved words in the transcript** (workbench; the same component and
  rules as Reading's switch, §4.5, with no route, migration, setting or stored
  data): after the answers are revealed and **Show the full transcript** is
  open, the switch above it (off by default) reads `GET /vocabulary` and marks
  the lines of the transcript. The reference answers, rationale, cited evidence
  lines, the questions, the script a reader opens before answering, and dictation
  (including the original sentence it shows after a check) are never marked.
  The saved list is not read while the switch is off or the transcript is
  closed; the transcript lines are memoised so a keystroke in an answer does not
  rebuild the marks. Code: `web/src/pages/Listening.tsx` (`TranscriptView`),
  `web/src/pages/reading/SavedWordMarks.tsx`; tests:
  `web/src/pages/ListeningSavedWords.test.tsx`.
- **Not in the public demo:** the routes are not on its allowlist, the three
  tables must be empty in a demo artifact, and the demo UI has no Listening view.
  Because the demo's migration ledger must equal the embedded migrations, a demo
  artifact built before `014` (or before `021`) is refused by a server that has
  it; the deployed demo keeps its own pinned release. The script routes are not
  on the allowlist either.

### 4.4 Daily Listening (pull, prepare, notify)

One **pull** operation, `ListeningDailyService.Pull`, is shared by the
workbench's "Pull now" (`POST /listening/pull`) and the operator command
`cmd/listening-pull` (`/app/listening-pull` in the image; run by hand or by a
timer the owner installs from `scripts/daily/systemd/`). Both are built from the
same configuration by `listening.NewServices`. The server runs no scheduler and
no background work. Every part is off by default; a pull is possible when a
playlist source or the automatic preparation is enabled, otherwise `503`.

1. **Source** (`LISTENING_PLAYLIST_SOURCE=youtube`): one playlist's official
   metadata through YouTube Data API v3 `playlistItems.list` (`part=snippet,
   contentDetails,status`, `fields` restricted to video ID, title, position,
   publication time and privacy status). Bounded: at most
   `LISTENING_PLAYLIST_MAX_ITEMS` (1–200, default 50) entries, 50 per request,
   `YOUTUBE_TIMEOUT` per request, 1 MiB per response, no redirects, page tokens
   validated. The key travels in the `X-Goog-Api-Key` header, never in a URL,
   error or log. Private, deleted and malformed entries are skipped and counted.
   Nothing else is fetched: no media, captions, pages or transcripts, and no
   speech recognition.
2. **Deduplication by video ID** (`listening_playlist_items`, primary key
   `video_id`): a video is recorded once. A new ID creates a material (the
   official title, the canonical link) with no transcript, which is
   "Waiting for a transcript"; an ID that already has a material, including one
   saved by hand, is linked to it and creates nothing.
3. **Preparation** (`LISTENING_AUTO_PREPARE=daily`, which requires
   `LISTENING_PROVIDER=openai`): at most `ListeningDailyPreparationCap` = 1
   attempt per local day in `LISTENING_TIMEZONE` (an IANA name; the binary
   embeds the zone data), whatever its outcome, counted across the button, the
   command and the timer and enforced by a partial unique index on `pull_day`.
   The candidate is the oldest playlist material whose latest transcript has no
   exercise and no attempt, and whose latest attempt is neither unfinished nor
   unknown. It goes through the same `prepare` path as the explicit button
   (§4.3). A failed or unknown attempt is never retried by a pull; a material
   with an unknown attempt does not block the others. Explicit clicks are not
   counted against the cap.
4. **Notification** (`LISTENING_NOTIFY=telegram`, which requires the automatic
   preparation): only the lesson this pull prepared, once (a partial unique
   index on `exercise_id` for pull attempts). One Telegram Bot API `sendMessage`
   with `domain.LessonReadyNotice.Text()`, the title only: never transcript
   text, answers, links or credentials. The token is in the Bot API path, so no
   error includes the URL; redirects are refused. A material waiting for its
   transcript never produces a notification.

**Attempts before calls.** A preparation (`listening_preparations`) or a send
(`listening_notifications`) is inserted before the outside call, with a
deadline (the call's timeout plus 30 s), and finished once by an UPDATE guarded
by `finished_at IS NULL`, in a write detached from the caller's cancellation.
The decision to start (in progress, unknown, eligibility, cap, key replay or
conflict) is taken in the same SQLite write transaction as the insert, so the
server and the command, on one database file, cannot both start one. Outcomes:

| Outside answer | Preparation | Notification |
| --- | --- | --- |
| usable answer | `completed` | `sent` |
| answered with an error, or unusable output | `failed` | `failed` (`refused`) |
| the request never left (connection refused, DNS) | `failed` | `failed` (`not_sent`) |
| sent, then a timeout, a dropped connection or an unreadable answer | `unknown` | `unknown` (`no_response`) |
| unfinished after its deadline (the process died) | `unknown` (derived on read) | `unknown` (derived on read) |

"Sent" is decided with `httptrace.WroteRequest`. An `unknown` outcome may have
been processed and billed, or delivered: nothing retries it, and a new explicit
call needs `confirm_unknown_retry: true`. A client that lost a response looks
its key up first (`GET /listening/preparations/{key}`,
`/listening/pull-runs/{key}`, `/listening/notifications/{key}`); resending the
same key replays the stored record and never calls again. The HTTP handlers
detach the work from the client's cancellation, so a closed browser tab does
not discard a result.

**Runs never overlap.** `listening_pull_runs` holds at most one `running` row
(a partial unique index). A pull inserts it with a lease (the source budget,
the preparation and notification deadlines, plus one minute) and finishes it
once with each step's outcome: source `disabled`/`ok`/`failed` (with
`source_timeout`, `source_unavailable`, `source_refused` or `invalid_response`),
item counts, preparation `disabled`/`nothing_to_prepare`/`daily_cap_reached`/
`completed`/`failed`/`unknown`, and notification `disabled`/`nothing_ready`/
`sent`/`failed`/`unknown`. While another run holds an unexpired lease, a pull
starts nothing (`409` with that run; the command exits 4). A run past its lease
reads as `interrupted` and is marked so by the next pull. A source failure is
recorded and the other steps still run. The last run is the visible outcome
(`GET /listening/daily`, `listening-pull status`).

The public demo refuses to start with any Daily Listening part enabled, does
not route `/listening`, and requires the four tables to be empty.

### 4.5 Exam Reading v1

A private workbench section for exam-style reading practice over a French
passage. It is source material plus exercises; it feeds the learning workflow
only through §4.1. Migration `016`.

- **Lesson** (`reading_lessons`): a title, an optional `https` source link
  (stored as text, **never fetched**) and its origin:
  - `learner`: the learner's own passage;
  - `authored`: a passage of the embedded pack `internal/reading/pack/reading_pack_v1.json`
    (`flh_reading_pack_v1`, original practice material, not official exam
    items, no certified CEFR level), unique by `pack_passage_id`.
- **Passage** (`reading_passages`): versions of the text as paragraphs with
  stable IDs `p1…pN`.
  - Split on blank lines; each paragraph's wording is kept exactly (outer
    whitespace trimmed).
  - Bounds: 6,000 characters, 30 paragraphs, 1,500 characters per paragraph.
  - A new version never rewrites an earlier one, and an authored passage
    cannot be replaced.
  - The form can be filled from a `.txt` or `.md` file in the browser
    (`web/src/pages/reading/articleFile.ts`): byte-order mark and CRLF are
    normalised; from Markdown, leading YAML front matter and wikilink brackets
    are removed and an empty title takes the front matter's `title` or the
    first `# ` heading outside a fenced code block (``` or ~~~, running to the
    end of the text if never closed; a fence indented four or more spaces, or
    inside a list item or quote, is not recognised). The text itself is not
    changed. Limits that are exceeded are named; nothing is cut.
- **Exercise** (`reading_exercises`): one exercise over one exact passage
  version: validated content (`items` with `kind`, French `question` and
  `reference_answer`, `accepted_alternatives`, `wrong_answers` with English and
  Chinese reasons, `evidence` as `{segment, excerpt}`, `explanation_en`/`_zh`)
  or a non-secret failure code. Provenance is `authored:flh_reading_pack_v1`
  or `openai:<model>:reading_exercise_v1`. `ValidateReadingExercise` refuses:
  - anything but 2–5 items with exactly one `main_idea`, at least one `detail`
    and at most one `inference`;
  - a citation of a paragraph that does not exist;
  - an excerpt that is not verbatim in its paragraph, **or occurs there more
    than once** (it could not be highlighted unambiguously);
  - an answer listed as both accepted and wrong;
  - blank or oversized text.

  Authored exercises additionally need wrong answers and a
  `no_inference_reason` when there is no inference item. The pack is validated
  at startup; a bad pack stops the server.
- **Authored examples:** `GET /reading/examples` lists them, and
  `POST /reading/examples/{id}` imports one with its reviewed exercise. It makes
  no model call; importing again replays it, and different content conflicts.
- **Generation:** `READING_PROVIDER=openai` (default `disabled`, reuses
  `OPENAI_*`) or `READING_PROVIDER=anthropic` (reuses `ANTHROPIC_*`; one tool,
  `record_reading_exercise`, sent without `strict`; provenance
  `anthropic:<model>:reading_exercise_v1`; same instruction and payload, validation
  and error classes) enables one explicit `POST /reading/lessons/{id}/exercises` per
  click over the latest passage version.
  - The request discipline is the Listening generator's. The model sees
    paragraph IDs and text only.
  - **Attempts before calls:** `reading_preparations` follows the same rules as
    §4.4 — optional `Idempotency-Key`; lookup by key; `in_progress`,
    `completed`, `failed`, or `unknown` (timeout, lost response, or unfinished
    past its deadline); a new call after `unknown` needs
    `confirm_unknown_retry`; nothing retries automatically.
  - Disabled answers `503` and stores nothing; reads never call a provider.
- **Workbench:**
  - The passage stays visible while the learner answers.
  - Reference answers, alternatives, wrong-answer reasons, explanations
    (English/Chinese per the Explanation-language preference) and evidence
    highlights appear only after reveal.
  - **Show in the passage** scrolls to the paragraph and marks the excerpt.
  - Inference items are labelled as such; the material is labelled practice,
    not an official assessment.
  - Typed answers are never sent; they are kept on this device only
    (`web/src/keptText.ts`, 14 days) so a reload keeps them. Self-checks stay
    in component state.
  - A missed point becomes a `learning_capture_v1` (`source: manual`) only on
    **Save learning record**; its context names the lesson, passage version,
    question and excerpts.
  - After "I missed it" the question also offers **Save to Mistake Notebook**,
    a one-click save of the same kind of capture: the question as the original
    input, the same context and `source_ref`; the typed answer goes with it
    (`attempt`) only when the learner ticks **Include my answer** (unticked at
    first). Listening offers the same one-click save after "I missed it". The
    self-check itself stores nothing. Once saved, the button is replaced by the saved message;
    a `409 source_already_saved` (the same miss saved earlier) adds no second
    record and is reported as saved.
- **Mark my saved words** (switch above the passage, off by default; no route,
  migration, setting or stored data of its own). Switching it on reads
  `GET /vocabulary` each time (a failed read shows an error with Retry and leaves the
  passage as it was) and marks, in the passage only, the words and phrases of the
  saved terms (the Concept target and the terms of its current examples):
  whole words, case and accents ignored, `'` and `’`, hyphen and space equal,
  the longest match wins, no lemmatisation (verb forms and plurals not saved may
  be missed; the page says so). Clicking or pressing a mark opens the stored
  meaning, example sentence, the learner's own original words and a button to
  open that record. Marks come from the saved list alone, never from an exercise,
  and are never put on questions, answers or evidence quotes; an evidence
  highlight stays one plain highlight. At most 2000 terms are used (the page says
  when more were saved); an empty passage disables the switch and reads nothing.
  Code: `web/src/pages/reading/vocabMarks.ts` (matcher), `SavedWordMarks.tsx`.
- **Mark the structures I asked about** (second switch above the passage, off by
  default; no migration, setting or stored data). Switching it on reads
  `GET /reading/lessons/{id}/asked-marks` each time (a failed read shows an error
  with Retry and leaves the passage as it was). The server derives the marks on
  each read, for the lesson's latest passage: the structures are the active
  Concepts with at least one supporting unit (CURRENT extraction, effective
  admission active, CURRENT SAME); an orphaned or retired Concept, or one whose
  units are all suppressed, is not marked. Each is matched by its target and by
  the canonical wording of its supporting units, with the saved-word rules
  (whole words and phrases, case and accents ignored, `'` `’` hyphen and space
  equal, a line break ends a phrase, the longest match wins, then the earliest;
  no lemmatisation, so a conjugated, plural or elided form is missed and the page
  says so); at most 2000 terms. A mark carries its Concepts; each Concept lists
  its supporting units' records (one per record, by entry ID, at most 5, with
  the count before the cut): the learner's original input and context and when it
  was asked. Clicking or pressing a mark opens a card with each question's
  original input and the local day it was asked (the context is in the answer but
  not shown), each with a button that opens the record. No exercise is read, so a mark never depends on a question
  or its answer; until the shown exercise's answers are revealed the page draws
  no asked mark that overlaps one of its evidence excerpts (and says so), and
  marks are never put on questions, answers or evidence quotes. An asked mark has
  a dashed underline and a raised "?"; a span that is both a saved word and an
  asked structure is one button with both looks whose card shows both, so neither
  covers the other; saved-phrase highlights are untouched. One card is open at a
  time, and switching either set of marks closes it. Code:
  `internal/application/reading_asked_marks.go`,
  `internal/transport/http/reading_asked_marks.go`,
  `web/src/pages/reading/AskedMarks.tsx`.
- **Not in the public demo:** the routes are not allowlisted and the four
  tables must be empty in demo artifacts.

### 4.6 Exam Writing v1

A private workbench section for exam-style writing practice: a task, drafts
saved as immutable versions, and optional feedback on one chosen version. It
feeds the learning workflow only through §4.1. Migration `017`.

- **Task** (`writing_tasks`): a title, a French prompt, up to 8 content points
  and a word range (default 60–120, at most 400). Its origin is:
  - `learner`: the learner's own task;
  - `authored`: a prompt of the embedded set
    `internal/writing/prompts/writing_prompts_v1.json` (`flh_writing_prompts_v1`,
    original practice tasks, not official exam items, no certified CEFR
    level), unique by `prompt_id`. Starting it again returns the same task.
    Each authored prompt carries an example first draft with deliberate
    mistakes.
- **Draft** (`writing_drafts`): versions `1…20` of the learner's text (at most
  3,000 characters). Saving never rewrites an earlier version; a text
  identical to the latest version is refused (`409 unchanged`).
  - **Word convention** (`CountWritingWords`, shown with every task): a run of
    letters or digits is a word, and an apostrophe or hyphen inside it keeps
    it one word (« l'invitation », « peut-être »); numbers count; punctuation
    alone does not. The UI's live count uses the same pattern.
- **Feedback** (`writing_feedback`): one report about exactly one draft
  version (`draft_id`): validated content or a non-secret failure code, with
  `openai:<model>:writing_feedback_v1` provenance. The content is:
  - `task_fulfilment` (`rating` `met`/`partly_met`/`not_met`, which is not a
    score, plus English and Chinese comments) and `clarity` (comments);
  - at most 8 `corrections`, each with a `quote` from the draft, a
    `category` (`grammar`, `vocabulary`, `spelling`, `register`,
    `punctuation`, `organisation`), a hint and a reason in English and
    Chinese, and a `suggestion` that differs from the quote.

  `ValidateWritingFeedback` refuses anything else. The model's output is
  decoded without grounding fields, so it cannot claim a location. The server
  then **grounds every quote against the exact text of that version**:
  `located` when it occurs exactly once (with its rune offset `start`),
  `ambiguous` when it occurs more than once (no position is invented), and
  `not_found` otherwise. A report is never re-attached to another version: a
  revision has no feedback until it is requested for that version.
- **Generation:** `WRITING_PROVIDER=openai` (default `disabled`, reuses
  `OPENAI_*`) or `WRITING_PROVIDER=anthropic` (reuses `ANTHROPIC_*`; one strict tool,
  `record_writing_feedback`; provenance `anthropic:<model>:writing_feedback_v1`; same
  decoding, grounding, error classes and unknown-outcome rule) enables one explicit
  `POST /writing/drafts/{id}/feedback` per click. The request deadline follows the
  selected provider's timeout.
  - The request discipline is the Listening generator's. The model sees the
    task, its content points and range, the word count and the draft.
  - **Attempts before calls:** `writing_feedback_requests` follows §4.4's
    rules — optional `Idempotency-Key`; lookup by key; `in_progress` (at most
    one per task), `completed`, `failed`, or `unknown`; a new call after
    `unknown` for that version needs `confirm_unknown_retry`; nothing retries
    automatically.
  - Disabled answers `503` and stores nothing. Tasks, drafts, revisions and
    comparisons never call a provider. A failed or unknown request never
    changes a draft.
- **Workbench:**
  - The versions list shows which version is selected. The editor starts from
    the latest version and saves the next one.
  - **Compare** shows a word-level difference between two versions, always
    from the older to the newer.
  - The feedback panel says which version it is about. It names the other
    versions that have their own feedback and never shows their reports.
  - Hints are shown first; **Show suggested wording** reveals the suggestion
    and its reason. **Show in version N** marks a quote in that version's text
    only for a correction the server `located`. An `ambiguous` quote says it
    appears more than once. A `not_found` quote is listed apart under **Not
    found in this version**, and a display guard treats any grounding that the
    version's text contradicts the same way.
  - Comments, hints and reasons follow the Explanation-language preference.
  - **Save this mistake…** posts one `learning_capture_v1` (`source: manual`)
    only on **Save learning record**. The input is the quoted phrase, the
    learner's revised wording and the stored reason. The context names the
    task, version, feedback and generator. No Concept and no mastery.
- **Not in the public demo:** the routes are not allowlisted and the four
  tables must be empty in demo artifacts.

### 4.7 Speaking v1

A private workbench section for spoken practice: authored prompts, takes
recorded and played back in the browser, confirmed transcripts, and optional
feedback on one chosen transcript version. It feeds the learning workflow only
through §4.1. Migration `018`.

- **Exercise** (`speaking_exercises`): one per prompt of the embedded set
  `internal/speaking/prompts/speaking_prompts_v1.json`
  (`flh_speaking_prompts_v1`, validated at startup). The set starts with three
  original practical prompts: respond to an invitation, ask for information,
  explain a change of plan. Fifteen machine-written prompts follow (F38C-002:
  five each aimed at A2, B1 and B2; voice messages and short talks on everyday
  topics). Each has `authorship: machine_unreviewed` (no teacher has reviewed
  it, and the page says so, like the starter course) and a `brief_en` and
  `brief_zh` saying what the task asks. Every prompt has content points, a
  duration range (at most 120 s) and an example transcript with deliberate
  mistakes. They are not official exam items and carry no certified CEFR level.
  Starting a prompt again returns the same exercise. Authorship and briefs are
  not part of the fingerprint below; a new prompt is a new `id` appended to the
  set, and the published fingerprints are pinned by
  `internal/domain/speaking_prompts_set_test.go`, so adding prompts never
  changes a started exercise.
  - The exercise stores the wording it was started with, and its takes belong
    to that wording. Reads compare it with the set (`content_fingerprint`:
    SHA-256 of Go's `encoding/json` encoding of `{title, situation,
    requirements, seconds_min, seconds_max}` in that order, as stored):
    `pack_status` is `current`, `changed` (the set was corrected
    later) or `removed`. A changed or removed prompt keeps its exercise and
    takes unchanged, the set's example transcript is not shown beside the
    older wording, and starting the prompt again stays `409 prompt_conflict`.
    For a `changed` prompt the exercise view also returns the set's wording as
    `current_prompt` (with its own `content_fingerprint`; null otherwise),
    read-only, so the workbench can show both. Several exercises per prompt
    (prompt revisions) would need a migration and are not implemented
    (`docs/plans/SPEAKING-PROMPT-REVISIONS.md`).
- **Take** (`speaking_takes`, numbered `1…20`): recorded with MediaRecorder,
  uploaded as a file, or typed (`audio_source` `recording`, `file` or `none`).
  - **Audio stays in the browser.** Recording and playback make no request.
    **Use as take N** stores only metadata: the canonical type, size, SHA-256
    and browser-measured duration. No column can hold audio.
  - The same audio saved again for the same exercise (a lost response, a
    double click, a second tab) names the existing take (`200`,
    `Idempotency-Replayed`): decided in the write transaction, so concurrent
    saves of one recording make one take. The same SHA-256 with other
    metadata is `409 take_conflict`. A typed take (no audio) holds nothing until
    its transcript is confirmed, so a typed save while the exercise's latest
    take is a typed take with no transcript names that take too (`200`,
    replayed); otherwise a typed save is a new take.
  - Accepted types are those both of the provider's pages list: `audio/webm`,
    `audio/mp4` (m4a), `audio/mpeg` (mp3) and `audio/wav`. The limits are
    8 MiB and 120 s. The server enforces the size and the declared duration,
    but it cannot decode audio, so the duration is the browser's measurement.
- **Transcription** (`speaking_transcriptions`,
  `speaking_transcription_requests`): opt-in
  `SPEAKING_TRANSCRIPTION_PROVIDER=openai` with an explicit
  `SPEAKING_TRANSCRIPTION_MODEL`. It reuses `OPENAI_API_KEY`, `OPENAI_BASE_URL`
  and `OPENAI_TIMEOUT`.
  - `SPEAKING_TRANSCRIPTION_PROVIDER=local` uses the same adapter against the
    local transcription service (`tools/speaking`, contract
    `tools/speaking/CONTRACT.md`) at `SPEAKING_TRANSCRIPTION_BASE_URL`, with its
    own `SPEAKING_TRANSCRIPTION_TIMEOUT` (default 60 s) and no API key, so it
    runs beside `SPEAKING_PROVIDER=openai` or `anthropic`. `SPEAKING_TRANSCRIPTION_MODEL` is
    the service's `deployment_id`; an answer naming another deployment is
    refused (`provider_unavailable`), and audio the service refuses (HTTP
    413/415/422) is `invalid_output`. A connection closed without an answer is
    a definite `provider_unavailable` (the service bills and keeps nothing, so
    a new click is safe); a timeout stays `unknown`. The request deadline is
    the longest of `OPENAI_TIMEOUT`, this timeout and, with Anthropic feedback,
    `ANTHROPIC_TIMEOUT`, plus 30 s. Transcription has no Anthropic provider.
  - One `POST /speaking/takes/{id}/transcriptions` per click, after a panel
    that names the take, its length, size and type, and the provider.
  - The audio travels as base64 inside JSON: the HTTP boundary accepts browser
    bodies only as JSON, and it is unchanged.
  - Before any call, the server checks the type, the size, the magic bytes for
    that type, and that the audio's SHA-256 and type are the take's.
  - The adapter sends `multipart/form-data` to `{base}/audio/transcriptions`
    with `file` (named `take.<ext>`, with its type), `model` and
    `response_format=json`, and reads only `text`. It sends no language field
    (its name differs between models) and no prompt, so the transcript is not
    nudged towards the expected answer.
  - The audio is held in memory for that call only and never written.
  - Requests follow §4.4's attempt-first rules: one in progress per exercise;
    an `unknown` outcome for that take needs `confirm_unknown_retry`; a same-key
    resend with other audio is `key_conflict`. A machine transcript is
    `openai:<model>:speaking_transcription_v1` or
    `local:<deployment_id>:speaking_transcription_v1`.
- **Confirmed transcript** (`speaking_transcripts`, versions `1…10` per take):
  the learner checks the text and confirms it.
  - The origin is decided by the server: `transcription` (the machine
    transcript unchanged), `corrected` (an edit of it or of an earlier
    version) or `typed`.
  - Versions are immutable; a text identical to the latest is refused
    (`409 unchanged`). Feedback is requested only for a confirmed version.
- **Feedback** (`speaking_feedback`, `speaking_feedback_requests`): opt-in
  `SPEAKING_PROVIDER=openai` (reuses `OPENAI_*`) or `SPEAKING_PROVIDER=anthropic`
  (reuses `ANTHROPIC_*`; one strict tool, `record_speaking_feedback`; provenance
  `anthropic:<model>:speaking_feedback_v1`; same instruction, user payload,
  decoding, validation, grounding and unknown-outcome rule; failure codes follow
  the Writing Anthropic adapter, so a truncated answer or a 200 body that is not
  JSON is `invalid_output`, where OpenAI stores `provider_unavailable`). One
  explicit `POST /speaking/transcripts/{id}/feedback` per click, with Writing's
  discipline (§4.6). The Anthropic adapter has been tested against local fake
  servers only.
  - **Content:**
    - `task_fulfilment` (`met`/`partly_met`/`not_met`, which is not a score);
    - `clarity`;
    - at most 4 `improvements`, each with `grammar`, `vocabulary`,
      `register` or `organisation`. There is no spelling, punctuation or
      pronunciation category: those belong to the transcriber, or cannot be
      heard in text.
  - Every quote is grounded server-side against that exact version (`located`
    with a rune `start`, `ambiguous`, `not_found`).
  - `ValidateSpeakingFeedback` also refuses any English or Chinese comment
    that judges pronunciation, accent or intonation, or claims a score, grade,
    CEFR level or exam result.
  - A report names its take and version and is never carried over to another
    version.
- **Practice overview** (`GET /speaking/practice`, `speaking_practice_v1`)
  and **export** (`GET /speaking/export`, `speaking_attempt_export_v1`):
  read-only, derived from the records on every read, no provider call.
  - Each take (attempt) has a derived `state`: `awaiting_transcript`,
    `transcribing`, `transcription_failed`, `transcription_unknown`,
    `transcript_to_confirm`, `awaiting_feedback`, `feedback_in_progress`,
    `feedback_failed`, `feedback_unknown` or `feedback_ready`. Only the latest
    confirmed version counts: a report on an earlier version is about other
    words, so a new version is `awaiting_feedback` again. A completed report on
    the latest version completes the take; a later request about the same
    version (running, failed or unknown) does not undo that.
  - The summary counts takes by state. Only `feedback_ready` counts as
    completed; waiting, failed and unknown outcomes are counted apart, and the
    counts add up to the takes.
  - The queue gives one next step per exercise from its latest take (an
    earlier, abandoned take is not a task). Every started exercise whose
    latest take is not complete has a step whatever the providers'
    configuration; only a complete take whose feedback raised nothing has
    none. The reason follows from the take's state, most urgent first
    (`priority` is ordinal): `check_unknown_outcome`, `request_failed`,
    `confirm_transcript`, `add_transcript`, `request_feedback` (feedback on) or
    `review_without_feedback` (a checked transcript while feedback is off:
    review it against the prompt and answer again), `answer_again` (feedback
    with improvements), `start_first_take`, `request_in_progress` (a request
    is running; it reads as unknown after its deadline); then the prompts not
    started, in set order.
  - Each step says which request it concerns, `request` (`transcription`,
    `feedback`, or null when none applies, e.g. a typed take awaiting its
    transcript), and whether that provider is on now (`request_enabled`), so a
    failed or unknown request is still reported as failed or unknown when its
    provider is off, with what is still possible instead. Steps of started
    exercises carry their `pack_status`.
  - `resume` is the step of the most recently active exercise whose latest
    take is not complete, or null.
  - The export is NDJSON, one line per take: the exercise reference (`id`,
    `prompt_id`, `prompt_set`, `content_fingerprint`, `pack_status`), the
    take's metadata and state, its transcriptions, confirmed versions and
    feedback with their provenance. Audio was never stored, so it is never
    exported. There is no import: the format is a record of practice, not a
    backup (use the database backup, RELEASE.md).
- **Workbench:**
  - **Speaking practice** (the list) shows the summary, **Continue where you
    left off** (`resume`), the queue with one sentence per reason, request and
    availability (a corrected prompt is noted), and the export link. Opening
    an exercise at a take moves focus to that take.
  - A corrected prompt shows the wording answered with its revision (the
    fingerprint's first 8 hex digits), the set's corrected wording behind a
    disclosure with the changed fields, and on each take and in **Attempts**
    the revision it answered.
  - With feedback off, a take's checked version offers a self-review: the
    prompt's requirements as ticks that stay in the page (never saved, sent
    or scored) and the take's length against the target.
  - A transcript confirmation or a typed take save whose answer was lost offers
    **Check whether it was saved**; confirming again after a lost answer
    recognises the version already saved instead of reporting "unchanged".
  - **Compare** also looks each improvement of the earlier version's report up
    in the later transcript (suggested wording appears / quoted words still
    there / neither): a text check, not a judgement.
  - Takes (`aria-pressed`) and their confirmed versions; local playback while
    the audio is in memory, with an honest note once it is gone. After a
    reload or a restore, **Choose the same audio file again** keeps a file in
    memory only when its SHA-256 is the take's, so it can be played and
    transcribed again; any other file is refused.
  - **Attempts** lists each take with its audio source, latest version,
    the report that counts (rating and number of improvements) and its state.
  - Hints before **Show suggested wording**. **Show in version N** marks only a
    `located` quote.
  - **Compare** diffs any two confirmed transcripts, from earlier to later.
  - A denied permission, a missing device and a browser that cannot record
    each say so and keep the file and typed fallbacks.
  - **Save this mistake…** posts one `learning_capture_v1` (`source: manual`)
    on explicit confirmation. Its context names the exercise, take,
    transcript version and feedback. **Open record #N** returns with
    **← Back to Speaking**. No Concept, score or mastery.
- **Not in the public demo:** the routes are not allowlisted, and the seven
  tables must be empty in demo artifacts.

**Speaking practice workspace (workbench):**
- Each take states what the page has: in-page audio (never stored) or none, and its transcript.
- Each version says who wrote it.
- A corrected version shows the learner's edits against the machine transcript. This is a text
  comparison, never a pronunciation judgment.
- Each attempt state has a next-action sentence.
- A comparison says both takes answered the same stored prompt.
- Details: `docs/validation/SPEAKING-WORKSPACE.md`.

### 4.8 Mistake Notebook v1

One private place to revisit the misses a learner saved from Listening,
Reading, Writing and Speaking. A notebook item is an ordinary learning record
(§4.1), saved with a structured **source reference**. Migration `019`.

- **Source reference:** the optional `source_ref` of `learning_capture_v1`:
  `{"type", "record_id", "item", "attempt"?}`.
  - `type` is `listening_item`, `reading_item` (an exercise and its 1-based
    question), `writing_correction` or `speaking_improvement` (a feedback
    report and its 1-based correction or improvement).
  - `attempt` is the learner's own answer. It is allowed only for listening
    and reading, and only when the learner ticks **Include my answer**.
    Writing and speaking quote the learner's own words from that exact
    version instead.
- **Checks:** the server checks the referenced item exists. It must be
  completed content, the item must be in range, and a writing or speaking
  quote must have been found in its version. A reference that fails any check
  is `422` and nothing is stored.
- **Storage:** the reference goes in `learning_capture_sources`, in the same
  transaction as the entry and receipt. The capture fingerprint covers it only
  when it is present, so every other capture keeps its fingerprint.
- **Duplicates:** `UNIQUE(type, record_id, item)` means one record per source
  item. A second save of the same item under another `capture_id` is `409
  {"code": "source_already_saved", "entry_id"}`, naming the record. The same
  `capture_id` replays as before.
- **No inference:** old records are never linked by parsing their prose or
  `capture_id`, and are never rewritten. `GET /entries/{id}/source` answers
  `linked: false` with a notice, and the record view says so.
- **Items:** `GET /mistake-notebook/items` (filter by `skill` and
  `marked=true`, newest first). Each item is resolved from its stored source:
  - the prompt (question, task prompt or situation) and category;
  - the learner's quoted words or included answer;
  - the reference answer or suggested wording, with the explanation in
    English and Chinese, and writing and speaking hints;
  - an exact `link` (listening material, exercise and transcript version;
    reading lesson, passage version and exercise; writing task, draft and
    version, and feedback; speaking exercise, take, transcript and version,
    and feedback);
  - the record's own text.
- **Retry marks** (`mistake_retry_marks`): append-only; the latest row per
  record is current. `PUT /mistake-notebook/items/{id}/retry {"marked"}` adds a
  row only when the state changes, and only for notebook records. A mark is
  not a Concept judgment, a score or a schedule.
- **Workbench (Mistake Notebook view):**
  - **Mistakes:** skill filter, "marked for retry" filter, **Show reference**,
    **Open source** (opens the skill view at that lesson, the writing task at
    that draft version, or the speaking take at that transcript version),
    **Open record**, and **Mark for retry**. Each item says the day it was saved
    (`saved_at`). A starter course reading or listening item names its source by
    its title ("Starter course · Jour N · …, question n"), not by lesson ID or as
    a workbook script; so does an item from the learner's own exercise on a
    starter lesson (`starter_course`).
  - The navigation link opens the notebook at **Mistakes** (a Home shortcut to
    Grammar or Vocabulary no longer sticks), but leaves a running retry session
    or practice where it was.
  - **Retry session:** Recall Practice over marked items from any skill. The
    reference stays hidden until **Reveal reference**. Typed answers and the
    self-check stay in the page: never sent, scored or scheduled. Taking an
    item off the list is a separate, explicit action.
    After Reveal, a typed answer is compared with the reference in the page
    (the dictation comparison, `web/src/pages/retryDiff.ts`) and the differing
    words are listed as hints, headed "reference answer" only for an authored
    reference and "suggestion" otherwise. The end of a session can repeat just
    the cards self-checked "Not yet", without a new request.
  - The four save forms send the `source_ref`, and show "already saved as
    record #N" for a duplicate.
- **Grammar / Vocabulary / Unclassified**
  (`GET /mistake-notebook/concepts?kind=&q=`, rule `concept_kind_view_v1`):
  - The Knowledge Library search (§9) runs over **active** Concepts, with its
    tokens, ordering and support rules.
  - Each Concept is classified by the `fr_l2_knowledge_v1` kinds of its current
    supporting units: all `grammar` gives Grammar; all `vocabulary` gives
    Vocabulary.
  - Mixed kinds, another kind (`morphology`, `orthography`, `pronunciation`,
    `usage`, `expression`) or no supporting unit stays unclassified, with the
    reason. There is no separate catalog and nothing is guessed.
  - Rows open the Concept in the Knowledge Library by its ID.
- **Not in the public demo:** the routes are not allowlisted, and both tables
  must be empty in demo artifacts.

**Sections v1 (learning home and source honesty).** No schema change.
- **Learning home** (workbench tab **Home**): one page naming the seven
  sections (Listening, Reading, Writing, Speaking, Grammar, Vocabulary,
  Mistake Notebook). It reads and writes nothing. Grammar and Vocabulary open
  the notebook's kind views; a Concept opens in the Knowledge Library, which
  shows its source records and starts Recall Practice. The default view is
  `home` ([§10.4](#104-workbench)).
- **Mine versus suggested:** an item keeps the learner's side ("What I got
  wrong": their quoted words or included answer, and their record) apart from
  the reference, which is labelled by `reference_origin`: `authored` (provenance
  `authored:<pack>`, written by the pack's author; authored does not mean
  reviewed) or `generated` (any
  model provenance; nobody reviewed it), with the stored `generator`. Nothing
  generated becomes a record, a confirmed mistake or a Concept membership
  except through the learner's explicit save.
- **Exact versions:** an item is always read from the version it came from.
  `latest_version` is set when the source now has a newer reading passage or
  listening transcript version. Opening a listening or reading item passes the
  exercise, item and version; the lesson marks that question, or says the
  lesson now shows another version or exercise instead of pointing at a
  different question. Writing and Speaking open the exact draft or transcript
  version, as before.
- **Unreadable source:** if a stored reference no longer resolves (a missing
  row: `missing`; a row that no longer yields the item: `unusable`), that item
  is listed with its stored reference only and nothing guessed; the rest of the
  notebook still loads, its retry mark still works, and a retry session leaves
  it out and says how many were left out.

### 4.8.1 Review Today (private workbench)

`GET /review-today` (`review_today_v1`) is one read-only queue of what the learner can act on now.
It is derived on every read from two existing sources and nothing else, with no table, schedule,
score or provider call:

- **Speaking:** steps of started exercises whose latest take is not complete. These are the
  `speaking_practice_v1` queue items, with the same reasons. A prompt not started is not due.
- **Workbook:** Mistake Notebook items the learner explicitly marked for retry. The reason is
  `retry_marked`, and `since` is the mark's time. An unmarked item is saved history.

**Reasons in words.** The response is unchanged: each item still carries its reason code. The
workbench shows the code only in the "Based on" line's `title`; the line itself says it in a short
sentence in each language (`today.why.<code>`), for every code the server defines
(`internal/domain/speaking_practice.go`, `retry_marked`) and for the notebook source types
(`today.sourceType.<type>`). It states only what the server judged from the take's state. A code
the catalog does not know is shown as it came. A web test reads the codes from the Go source, so a
new code without both sentences fails it.

**Order** (`BuildReviewToday`, stable for equal priorities):
1. `priority` (Speaking's ordinal priorities; `retry_marked` sits with `answer_again`);
2. the item waiting longest;
3. source;
4. `key` (`speaking:exercise:<id>`, `notebook:entry:<id>`).

**Contents:** each item carries its source's own JSON, so the workbench opens it the way that
section does:
- a Speaking step opens the exercise at its take;
- a notebook item opens the lesson it was saved from (`sourceOpen`).

`history` counts all saved work (notebook items, Speaking exercises and takes), including the
records that are also in the queue; the page says so ("Saved so far, including anything listed
above"). The page uses it to link to that work and to tell "nothing yet" from "all done".

**Cost.** Only the records marked for retry are resolved (`MistakeNotebookService.ReviewItems`:
their source and entry). Unmarked records are only counted for `history`, so a read follows the
size of the queue, not all saved history. With a 33-item queue, the median was 42 ms at 2,400 saved
records; resolving every record took 1.2 s (`scripts/validation/migration/health_perf.py`,
`docs/validation/R3-DATA-MIGRATION-AND-DAILY-LEARNING.md`). The full Mistake Notebook list still
resolves every record.

**Done for today** on a workbook item is the notebook's own `PUT …/retry {"marked": false}`. The
record stays, and the item leaves the queue on the next read, without a page reload. Never in the
public demo (not on its allowlist).

**One row per workbook question (R4).**
- Marked records of the same question appear as one row: the same lesson and item position (pack
  corrections keep positions), saved from several revisions.
- The row is led by the newest source version and waits since the earliest mark.
- The other records are listed in `also_entry_ids`, and "Done for today" clears each of them.
- Unresolved sources, and writing and speaking corrections, are never grouped.

**Next review (R4, advisory).**
- Each item's optional `schedule` comes from the existing ladder (`ScheduleFor` →
  `NextRecommendation`): the class, and the day and interval after a completed or a missed attempt
  today, each with its rule. A missed attempt restarts the ladder at +1 day, and a stuck step stays
  due today.
- Inputs are mapped as `ScheduleInputsFromExport` maps the export.
- Due days are calendar days in the learner's zone, stepped at local noon. Where clocks skip
  midnight (for example `America/Havana`), the due day starts at the change.
- Nothing is stored or applied: the queue stays what the learner marked.

**The learner's place.** Review Today unmounts when another section shows. A page-memory module (no
browser storage) keeps the steps hidden for this visit and the item opened, so "← Back to Review
Today" returns focus to that item. A failed save keeps its row and focus.

Details: `docs/plans/R4-WORKBOOKS-DAILY-PRACTICE.md`.

**Practice prototype (workbench, sealed synthetic fixtures):**
- **Fixtures.** A collapsed Review Today panel reads the extraction lane's sealed Extraction 2.1
  fixtures. They are re-hashed in the page: four `flh_practice_review_feed_v1` feeds, including a
  revision that withdraws and then restores items, and grading and study packets
  (`docs/validation/PRACTICE-FIXTURE-SOURCES.md`).
- **Review Today.** It starts with "Today's practice", at most three items. Each approved concept
  is a `practice` row with reason `practice_outcome`.
- **A visit** (`practiceSession.ts`, a pure reducer; `practiceStore.ts`, kept for the page's
  lifetime):
  - A source revision waits while a draft or a check is in flight.
  - Withdrawn items leave active practice and keep their history; restored items return with
    the same IDs.
  - A late check for a withdrawn item is refused.
  - Each action is applied once.
  - Every transition has a reason code.
- **Packets and tutors.** The study packet is previewed beside its copy. Two fixture tutor sessions
  show every agent proposal, classed by the documented rules, before anything is accepted for the
  visit.
- **Extraction 2.2 feeds** (`feedClient.ts`, sealed copy `extraction22Fixture.ts`):
  - It applies a feed once by `feed_id`. Older feeds are stale. Withdrawn IDs keep their history
    and the producer's `reason_code`, explained in both catalogs; an unknown code is shown verbatim.
  - It matches the extraction lane's reference client on their sealed replay cases.
- **Not offered.** The source view lists the items of the revision that the feed does not offer:
  support, the learner's decision and each quote's grounding, never as an exercise.
- **Feed timeout.** A timed-out feed request changes nothing. The row says so and offers an explicit
  retry, never an automatic one.
- **Ending a concept.** When today's items of a concept are settled, the page offers the next
  concept, or the study packet.
- **No storage.** It uses no route, table or provider. Its state disappears on reload, as the page
  says.
- **Details:** `docs/validation/DAILY-PRACTICE-R2.md`, `docs/validation/PRACTICE-FEED-SLICE.md`.
  Storage: `docs/plans/PRACTICE-STORAGE-DECISION-SHEET.md`.

**Learner zone and This week.**
- `GET /review-today?zone=` and `GET /learning-week?zone=` take the browser's IANA zone (empty
  means UTC; unknown is `400`). Review Today adds `zone`, `today` and each item's `since_day`.
- `learning_week_v1` counts seven local days from stored rows: production practice,
  reviewed material, the learner's own corrections and provider feedback, kept apart. An item
  counts once per kind and day.
- The week ends today, or `?weeks_ago=N` (0 to 52) times seven calendar days earlier in the same
  zone; anything else is `400`. Days are calendar days (stepped at local noon), so a
  daylight-saving change neither adds nor loses one. The response has the same fields; without
  the parameter it is what it was, except in zones whose clocks skip midnight (the days around
  that change are now listed correctly). Nothing is stored: an earlier week is derived from today's
  records, and a notebook "done" mark counts only on the day of its latest change.
- No share is shown below 20 counted actions. Corrections link back to their take version or
  draft.
- Each queue row names the record it is based on. "Hide for this visit" on a Speaking step is
  page-only.
- **Last 8 weeks** (page only) reads `weeks_ago` 0 to 7 one after another, only when opened, and
  lists each week's four counts. A week that cannot be read says so in its own row; closing the
  table or leaving the page aborts the reads. The weeks are separate reads, so work saved while
  they run can appear in some rows only. Each round of eight reads takes the browser's zone at its
  start.
- Review Today reads again when the tab is shown and the browser's day or zone is no longer the
  answer's `today` or `zone` (a tab left open past midnight, a device whose zone changed). Which
  clock names each day, and what a zone change does to past records: `docs/TIMEZONE.md`.
- A query string that cannot be parsed (a bad percent escape, a `;`) is `400` on both routes; the
  message does not repeat it.
- Details: `docs/validation/LEARNING-WEEK.md`.

**Portable learning history** (`learning_history_export_v1`, workbench and `cmd/history-export`):
- The export is NDJSON: a header, records with a portable `key`, and a footer with a count and
  SHA-256.
- Scope: Listening lessons, Speaking takes, Writing drafts and Mistake Notebook records. The
  server and `cmd/history-export` add two sections only on request (header `revision` 2,
  `docs/plans/R6-WB-HISTORY-EXPORT-SCOPE.md`): learning entries (`entries=true`, their original
  input and context only with `entry_texts=true`) and saved vocabulary (`vocabulary=true`). The
  page offers all three, unticked: the original text can be ticked only with the entries, and
  unticking the entries unticks it. The page never sends `entry_texts` without `entries`.
  The entries include the Mistake Notebook records' own entries, so `entry_texts=true` carries
  their words even without `notes=true`.
  Analyses and the Concept catalogue are **not** exported (a saved term carries its own Concept's
  identity); extending the scope is an owner decision.
- Revision 3 (FLHR37, owner T1) adds two more sections, also only on request and only from the
  server and `cmd/history-export` (the page does not offer them yet): saved phrases
  (`saved_phrases=true`, §4.8.2; `saved_phrase` records) and the starter course days done
  (`starter_days=true`; `starter_day` records). A saved phrase is one saved now (a removed one is
  not exported), with its source (`reading`/`listening`, the passage or transcript `version`, the
  `position`, and the `starter_key` of a starter course lesson), `saved_at` (the first save) and
  `state_since`; its key is `saved_phrase:created:<first save>`. The phrase and its sentence are
  learner text: included only with `phrase_texts=true`, which needs `saved_phrases=true`. A
  starter day is a day whose `done` is true in `GET /starter-course` (the same
  `StarterService.Overview`), with each part's `last_activity_at`; titles and themes are not
  exported. The import preview compares both kinds and checks their `included` flags and counts.
  Content error reports (§4.8.3) are **not** in this export: they live in `app.db` and travel with
  a whole-database backup, and have their own JSON download (`GET /content-error-reports/export`).
- Texts (transcripts; notes and drafts) are included only on request. Each is `included`,
  `omitted` or `absent`. Audio and credentials are never exported.
- Each Speaking transcript version carries `transcriber` (the provenance of the machine
  transcription it was confirmed from; `null` for a typed version). Additive (R6-WB-055).
- `exported_at` has a fixed nine-digit fraction, so the export preview's byte count equals the
  downloaded file's (R6-WB-045).
- `POST /learning-history/import-preview` reports integrity and `new`/`same`/`conflict` per key,
  with the resolution "keep stored", and reads older `speaking_attempt_export_v1` files. A file
  that fails its integrity check (`truncated`, `corrupted`) gets no per-line comparison: every
  line is `untrusted` and counted in `untrusted` (R6-WB-045). `transcriber` is compared only when
  both sides carry it. It never writes; there is no import.
- The header is outside the footer's checksum, so the check compares it with the records: a
  `counts` entry of a compared kind that disagrees (in a file otherwise `complete`), or a text or
  section that a `false` `included` flag covers, makes the file `corrupted`. A repeated key is
  listed in `problems` without changing integrity or rows (FLHX-HIST-002…004). The page names
  `uncompared_kinds`, and says when an export is larger than `check_max_bytes` (FLHX-HIST-008, 009).
- `cmd/history-export` writes nothing unless the NDJSON has its header, footer, record count and
  SHA-256 right and both answers are within 64 MiB; a failed write removes its partial file
  (FLHX-HIST-005…007).
- Details: `docs/validation/PORTABLE-HISTORY.md`.

**Make practice from notes** (Mistake Notebook mode, `practice_draft_v1`, workbench only):
- The learner selects notebook records and previews one draft per record: the stored source text,
  a draft question and the expected action, side by side. The question starts as stored French
  text (the item's question, or the learner's own words for a correction). Nothing is generated.
- Each draft carries its source revision: the stored source and the version the learner saw. A
  record whose source no longer resolves gets no draft and says why; a newer source version is
  reported, never followed.
- Approving is the notebook's own retry save, one mark per record. A repeated click, an approval
  retry after an error, or a deliberate second version therefore never adds a second Review Today
  item. A failed save keeps every draft and edit, and approving again resends only what failed.
- The edited wording, the second versions, the answers and the self-checks are never sent or
  stored on the server. The drafts, the selection and the answers (not the self-checks) are kept on
  this device ([§10.4](#104-workbench), "Unsaved text kept on this device") so a reload or signing in
  again finds them. Storing an edited prompt on the server needs a table the owner has not allocated: the proposal and its forward
  and rollback effects are in `docs/validation/NOTEBOOK-PRACTICE.md`.
- Practising (**Practise these drafts now**) behaves like the notebook's retry: nothing about the
  reference is on the page before **Reveal reference**; after it, a typed answer gets the same
  word-level differences as the retry (`RetryDifferences`, hints worded "may be", no score or
  count; an empty answer gets none). The finish page offers **Practise only the N not yet right**
  (the cards self-marked Not yet, same order, answers and self-checks cleared; cards with no
  self-check are counted as not yet and named). The answer and draft-question boxes have the
  French characters bar. No request is made and nothing is stored on the server.

### 4.8.2 Saved vocabulary (private workbench, migration 022)

The Mistake Notebook's **Vocabulary** mode (`web/src/pages/Vocabulary.tsx`) lets the learner save an
approved vocabulary term, find it again, review it and remove it.

- **A saved term is a Knowledge Concept, never text.** Two Concepts with the same spelling stay two
  terms, and a repeat save is the same term.
- **What can be saved:** a Concept that `concept_kind_view_v1` classifies as vocabulary, not retired.
  Its example must be one of its CURRENT supporting units (current extraction, admission `active`,
  CURRENT SAME). Anything else is `409` with a code: `not_vocabulary`, `unit_not_supporting` or
  `concept_retired`.
- **Storage:** append-only `vocabulary_marks` (saved or removed, one row per change of state) and
  `vocabulary_examples` (one row per Concept and unit). Each example records its record and its
  extraction id and version. Nothing learner-facing is copied: the list reads the Concept and each
  example's source again on every read.
- **On the page:**
  - each example's wording exactly as extracted;
  - its meaning in English and Chinese (generated, with the extractor named; null means not
    recorded);
  - the learner's own question and context, exactly;
  - its revision and current state.
  A change of source never hides a term: a newer extraction, a suppressed or reassigned unit, an
  orphaned or retired Concept, or an unreadable part is labelled where it occurs.
- **Search:** each token must prefix a token of the term, under `concept_lexical_normalization_v1`
  (accent- and case-blind, as the Knowledge Library). It covers the identity, the wording, the
  meanings, the sentence and the learner's words. Order: target accent-blind, then exact text, then
  Concept ID.
- **Review** is the existing Recall Practice of the Concept, hosted in the page. Nothing is stored,
  and a term without a current supporting unit offers no review and says why.
- **Cloze** (`web/src/pages/cloze.ts`, `VocabularyCloze.tsx`) is a typed fill-in round over the saved
  example sentences. The learner ticks words (none by default); a round has at most 10 sentences.
  When more than 10 are usable, the ticked words take turns in list order, one sentence each per
  turn, so the first words of the list cannot fill the round (fixed order, no randomness); the rest
  are counted as left out.
  The saved word (or the example's wording) is blanked where it occurs as a whole word, ignoring
  case and accents; an example with no sentence, or whose sentence lacks the word as written, is
  skipped and counted, and no inflected form is guessed. The answer is revealed only after Check, and is
  described as the same as the original, differing only in accents or capitals (compared
  letter by letter, so `ou`/`où` counts as an accent and added punctuation does not; a run of spaces
  or line breaks inside a saved phrase counts as one space), or different, next to the original sentence and the note that other wordings
  may also be right. There is no right/wrong, score or mastery. No request is made, nothing is
  written to browser storage, and the public demo does not include it.
- **Dictation** (`VocabularyDictation.tsx`; the pick is `takeTurns` in `cloze.ts`, shared with the
  cloze round) is a typed dictation round over the saved example sentences of the ticked words, at
  most 10 per round, in the same fixed turn order. Without a local French voice the start button is
  disabled and the explanation of the Listen buttons is shown beside it. Before Check a sentence has
  only "Listen once" / "Stop" and a text box: the sentence is not on the page, in a button name or in
  the DOM (the page's word list stays mounted but hidden behind a round, so its rows are not rendered
  while the round is open). After Check the saved sentence, the words that differ with their categories
  (`compareDictation`, the same hints as Dictation) and a Listen button are shown; there is no
  right/wrong, score or mastery. The end of the round lists the sentences whose words differed and
  offers to go over just those again, within the same round. No request is made, nothing is written
  to browser storage, leaving the round or the page stops the reading, and the public demo does not
  include it. Pinned by `VocabularyDictation.test.tsx`.
- **Removal** records a decision. Every example, the Concept, its units and any history stay, and
  saving again restores the term with its examples. Removing twice is safe.
- **Never in the public demo:** the routes are not on its allowlist, and the tables are empty in
  demo artifacts.
- Design, decisions and the persistence gate: `docs/plans/VOC-VOCABULARY.md`.

#### Saved from texts (private workbench, migration 026)

A learner with no extracted Concept can still keep a word: in a Reading passage, or in a Listening
transcript once the answers are revealed, selecting a word or phrase offers **Save word** (one press, one
request, no model); so does the dictionary panel's answer for a tapped word. While the panel shows an
answer the save row is inside it (`web/src/components/lookupSlot.ts`), so at most one bar is stuck to
the bottom edge; each new lookup, and Close, drops the last "Saved … Undo". The list sits under "Saved
from texts" on the Vocabulary page.

- **Not a Concept.** A saved phrase takes no part in Concept identity, support or resolution
  (`fr_l2_concept_identity_v1` is untouched). If the same word is later extracted, the two lists stay
  side by side and are never merged automatically.
- **What is stored** (append-only `saved_phrases`, `saved_phrase_events`): the phrase as selected (NFC),
  the sentence it stood in, its source (`reading` with the passage id and the paragraph id, or
  `listening` with the transcript id and the line number) and the time. Saving and removing append an
  event; nothing is updated or deleted, so a removal keeps the phrase, its sentence and its source,
  and saving it again brings it back under the same id.
- **Rules** (`internal/domain/saved_phrase.go`, `phrase_key_v1`): at most 6 words and 120 characters;
  the sentence at most 600 characters (a longer one is cut to a window around the phrase); the phrase
  must stand in the sentence. The comparison key is NFC, lower case, `’ ‘ ʼ ′` read as `'`, whitespace
  collapsed; **accents are kept** (`café` and `cafe` are two words). The same phrase in the same
  sentence is one saved phrase (a repeat is `changed: false`); the same word in another sentence is
  another.
- **In the text:** the selection must lie in one paragraph or line (`data-phrase-unit`); the learner's
  selection is kept until it is saved or cancelled. Saved phrases are marked where they occur with the CSS
  Custom Highlight API (whole words only, no lemmatisation, accent- and case-blind) and the text is not
  changed.
- **Practice:** the cloze round, the dictation round (needs a local French voice) and the Anki file reuse
  the saved-word code; the Anki file has one note per phrase with every sentence and source. Nothing is
  saved or sent by a round.
- **In the list:** each word shows the day it was first saved (`saved_at`) and a **Meaning** button: one
  press is one `GET /dictionary/lookup` (with the word in front of it in its sentence, as the Reading
  lookup sends it) and shows the entries or the base word, with the dictionary's source and licence line
  (`GET /dictionary/status`, read once per list); nothing is looked up before the press, nothing stored.
- **From the Knowledge Library:** a workbench keyword search that finds no Concept says that saved words
  are not Concepts and links to Mistake Notebook → Vocabulary.
- **Not on the public demo:** no route is allowlisted; both tables are classified empty for the demo
  artifact. No outbound request is made by any of this.

### 4.8.3 Content error reports (private workbench, migration 025)

Beside every Reading passage and question and every Listening question and full transcript, a
"Report an error" button opens a small form (what is wrong, one sentence). Two actions: **Copy report**
puts a plain-text report (the content's id, source title, place, category, the learner's words and an
excerpt) on the clipboard, with a select-and-copy box when the browser refuses; **Save report** stores
it (`POST /content-error-reports`), once per `report_id`. "My reports" on the Reading and Listening
lists reads the saved reports back (nothing is requested until it is opened) and offers the JSON export.

`content_error_reports` is append-only (triggers refuse an update or a delete). A report records the
learner's words and where they were looking; it never changes a lesson, an answer, a score, the Mistake
Notebook or a Concept, is never sent anywhere, and is not on the public demo. The server validates the
fields but does not look the content up: the title, place and excerpt are what the page showed
(a recorded limit; the proposal's server-side source lookup is not built).

### 4.8.4 Local dictionary lookup (private workbench, no migration)

Clicking (tapping) a word in a Reading passage, or in the full transcript a Listening lesson
shows after the answers are revealed, looks it up in a dictionary file the owner keeps outside
the repository. Format, rules and set-up: [DICTIONARY.md](DICTIONARY.md).

- **Off by default.** `FLH_DICTIONARY_FILE` (`config.DictionaryConfig`) names the file; empty
  means nothing is read, and the panel under the text says there is no dictionary file. With
  Compose, the setting names the host file; `compose.yaml` then gives the server
  `/run/flh-dictionary/dictionary.jsonl`, which `scripts/daily/compose.dictionary.yaml` (layered by
  `flh-daily.sh` only when the setting is set) mounts read-only. A `LICENCE.txt` next to the host file
  that `FLH_UID` can read is mounted read-only beside it (`/run/flh-dictionary/LICENCE.txt`) by
  `scripts/daily/compose.dictionary-licence.yaml`, which `flh-daily.sh` layers only then
  (`FLH_DICTIONARY_LICENCE`).
- **`internal/dictionary`** parses `dictionary_v1` (one JSON object per line: `word`, `pos`,
  `meanings`) once at start-up into an in-memory index. A missing, too large (128 MiB), non-regular
  or malformed file leaves the service in the `error` state with a reason (first bad line number,
  never the path); the server still starts. The package imports no network or process package
  (a test checks the imports).
- **Lookup rules:** normalize (NFC, lower case, `’`/`ʼ` as `'`, outer punctuation removed), then
  exact, then accent-insensitive, then (only with an apostrophe) the part after the last apostrophe;
  `match` says which step found it. Only when all of these find nothing, local word-form rules
  (`internal/dictionary/forms.go`: plural, feminine, -er/-ir/-re endings, a table of common
  irregular verbs, elision, a trailing `-vous`/`-moi`…) propose base words and keep those the file
  has (`match: "inflected"`, `forms: [{lemma, of, rules, entries}]`). Every base word found is
  listed with its rules, none is picked; a found word that the irregular table also knows (`a`
  beside `à`) lists that verb in `forms` too, and so does a found `-é`/`-ée`/`-és`/`-ées` word whose
  `-er` verb the file has (`arrivée`: `arriver`). An imperative with a hyphen-joined pronoun
  (`va-t'en`) is read as its verb before the part after the apostrophe. After an article (`before`
  = le, la, les, un, une, des, or `l'` in the word) the noun lines come first (`noun_first`;
  `internal/dictionary/context.go`), nothing dropped. Coverage on the starter course:
  `docs/validation/F38B-wordforms-coverage.md`.
- **Read-only:** `GET /dictionary/status` and `GET /dictionary/lookup?word=&before=`; nothing is stored,
  no provider or outbound request is involved, and the routes are not on the public demo allowlist.
- **UI:** `web/src/components/WordLookup.tsx` wraps only the passage and the revealed transcript;
  only `lang="fr"` text outside buttons, links and fields is clickable, so questions, answers and
  evidence stay inert and the reveal rule is unchanged. A typed box and a "look up the selected
  text" button cover the keyboard and phones; once an answer is shown they fold behind one toggle so
  the meanings come first, the page (or the passage's own scroll box, as Reading's on a wide screen)
  moves the tapped line out from under the sticky panel after the 600 ms double-click moment, and the last line names the source and licence the server read from a
  `LICENCE.txt` next to the file. A query with no letter or digit (a selected comma or
  `«`) is not sent; the panel says it is punctuation, not a word. The line is kept clear again
  whenever the panel grows. A 401 is said in words with the page notice's Sign in link inside the
  panel; while signed out, the tab being shown again asks the session once (`signedOut.tsx`).
  Messages are in the `lookup` catalog namespace.

### 4.8.5 Obsidian export (FLH-159)

`cmd/obsidian-export` (`internal/obsidianexport`) writes part of the learning record as Markdown notes
into `<vault>/FLH/`. It adds no route, table or setting, and it sends only `GET` requests:
`/learning-records`, `/analyses/{id}/effective`, `/mistake-notebook/items`, `/vocabulary`,
`/learning-week`, `/saved-phrases`, `/starter-course`, `/concepts` and
`/knowledge-library/concepts/{id}`. A Concept belongs to a record only through its CURRENT
supporting units. `flh-saved-phrases` lists the phrases saved now with their source and date (the
phrase and its sentence are learner text); `flh-starter` lists the starter course days with the
server's own `done` (FLHR37). A `404` or `503` from `/saved-phrases` or `/starter-course` means the server
does not offer that part: its note says so and the export goes on.

- **Privacy:** learner-authored fields only with `-include-original`; never audio or credentials.
  Generated or corrected text is exported, and withheld only when it repeats a whole learner text or
  line of 12 characters or more (or an example sentence was cut from one), so this is not
  anonymization.
- **Refusals:** a server that matches the invite tool's default ports or an instance under a local
  invite root is refused before any request; a non-loopback server needs `-allow-remote-server`, and
  `https` if a token is sent. No redirect or proxy is followed, and bare addresses in note text are
  broken so that they do not become links. The limits of this recognition are in
  [DAILY_USE.md §17](DAILY_USE.md#17-export-notes-into-an-obsidian-vault).
- **Files:** written through an `os.Root` on the vault. Each folder is opened one level at a time
  (no symbolic link), the note is written through that handle, and the path is checked to still lead
  there before and after the note appears; otherwise the write is taken back. Content goes to a
  synced temporary file first, which is hard-linked (new note) or renamed (replacement) into place;
  temporary files of killed runs are reported, not deleted. A file is replaced
  only while it matches the checksum in its own marker line; no earlier file is deleted.
- **Determinism:** fixed order and no generation time. The reads are separate requests, not one
  snapshot.
- **Dry run:** `-dry-run` takes the same path and leaves out only the call that writes a note, so on
  the same vault and answers its report lines are those of a run that succeeds. Nothing in the vault
  is created or changed, and what only writing shows (permissions, hard links, space) is not checked.

### 4.8.6 Starter course (flh_starter_course_v1)

Fourteen-plus days of ready-made practice for an empty instance, usable with every
provider off. No migration: it uses only the Reading, Listening and Writing tables.
- **Pack** (`internal/starter/pack/starter_course_v1.json`, built by
  `python3 -B content/starter/authoring/build.py`; `--check` fails when stale):
  15 days from A2 towards B1 about daily life in Québec and Canada. Each day has a
  reading passage with an authored exercise, a listening script with an authored
  exercise and a writing task. The pack's `source` is `machine_authored` with an
  English and a Chinese notice ("not official exam material, not reviewed by a
  teacher"); nothing in it is adapted from an exam or other published text.
  `starter.Parse` validates every day with the authored Reading, Listening-script
  and Writing rules and refuses fewer than 14 days, so a bad pack stops startup.
- **Import** (`POST /starter-course/import`) writes, in one transaction, the
  missing rows under unique keys `flh_starter_course_v1/dNN-reading|listening|writing`
  (`reading_lessons.pack_passage_id`, `listening_materials.pack_script_id`,
  `writing_tasks.prompt_id`). Exercises carry the generator
  `authored:flh_starter_course_v1`. A second import adds nothing. Day 1 is inserted
  last, so lists that show newest first start with it.
- **Removal** (`POST /starter-course/remove`) deletes a starter row with its starter
  passage, transcript and exercise only when the learner has not worked on it (no
  writing draft, no new passage or transcript version, no generated exercise or
  preparation, no playlist item or notification, no saved mistake, no saved phrase taken from it
  and no content error report about it); the others are
  kept and listed. The learner's own records are never touched. Not kept: text typed
  in a starter writing task but not saved (the task goes; a later Save is `404`), and
  a day where the learner only did a dictation or a practice. A word selected in a
  removed passage or transcript that is still open on screen is refused
  (`POST /saved-phrases` `410`).
- **Done and last activity** (derived on every read, no table, no score):
  `GET /starter-course` gives each part `last_activity_at`, the time of the
  learner's latest action on it, or `null` — for a writing task its latest saved
  version (`writing_drafts`); for a reading or listening lesson its latest saved
  mistake (`learning_capture_sources` naming one of its exercises) or saved
  word (`saved_phrase_events` with `saved = 1` from one of its passage or
  transcript versions; removing a word is not an action, so it never moves a
  lesson ahead of one worked on later). A day is `done` when any part has one
  (a removed word was saved first, so its day stays `done`). Import, re-import and removal
  write none of these rows, so they are never an action. Dictation, a practice,
  a reveal or a self-check store nothing and do not count.
- **Pack corrections:** import adds missing rows only and never rewrites a
  stored one, so a library that imported a day keeps that day's wording when a
  later pack corrects it (no migration); a day imported afterwards gets the new
  wording.
- **Home** shows the course with its source notice and each day's three parts:
  "Start day 1" until the learner has done something, then "Continue with day N"
  (N the first stored day not `done`; its reading, else listening, else writing),
  a "✓ worked on" mark on each `done` day with one sentence saying what the mark
  means, and a sentence instead of the button once every day is `done`. Before the
  button, the latest `done` day with a stored part whose `last_activity_at` is null
  says which parts are left, with a button for each (a server without that field
  gets no such sentence); `done` itself is unchanged. A starter day's reading lesson
  ends with that day's listening and writing (`GET /starter-course`, read only;
  nothing when it fails). Reading and Listening label a starter exercise as machine-written.
  A starter script has no recording: Listening reads it with the device voice
  (`listening.md`). A starter script has no workbook pack to compare with: its
  lesson's `script_revision` is null (`GET /listening/materials/{id}`), so the page
  offers no pack update.

### 4.9 Mock Exam v1

A private, timed reading-comprehension exam built only from authored material
(migration `020`). No provider is involved; nothing is an official score.
- **Forms** (`internal/exam/forms/mock_exam_forms_v1.json`, schema
  `flh_mock_exam_forms_v1`, validated against the reading pack at startup):
  `ce-examen-blanc-1` (3 documents, 9 questions, 20 min) and
  `ce-entrainement-express` (1 document, 3 questions, 90 s). Every question
  is a reading-pack question; its choices are the authored reference answer
  and the authored wrong answers (each with its English and Chinese reason),
  in an order fixed by a hash of the question id and the choice text.
- **Fixed text in Chinese.** The notice and each form's description are English text served by
  the backend. The workbench shows a Chinese sentence for them under the Chinese interface, keyed
  by form id (`exam.form.<id>.description`) and, for the notice, by its exact words
  (`exam.notice.forms_v1`); any other text is shown as served. French titles, passages, questions
  and choices are never translated. A web test reads the forms file, so a new form id or a
  reworded notice without a Chinese sentence fails it. Writing's task kind words (`email`,
  `message`) are translated the same way (`writing.format.<kind>`), and so are Reading's example
  kinds (`reading.format.<kind>`), Speaking's prompt kind (`speaking.format.<kind>`) and the
  Mistake Notebook's source types (`today.sourceType.<type>`). All use `codeWord` in
  `web/src/i18n/codeWord.ts`; a code the catalog does not know is shown as it came. Web tests read
  the reading pack and the speaking prompts file for the kinds.
- **Assembly is immutable:** a start (`Idempotency-Key`) freezes a copy of each
  question, its choices, key, explanations and evidence in
  `exam_session_items` with a content hash, plus the forms and pack hashes on
  `exam_sessions`. A later pack change never alters a running or past exam.
  The same key replays the session; another form under it is `409`.
- **Server-owned deadline:** `deadline_at` = start + duration, on the server's
  clock. Answers are append-only events (`exam_answers`) accepted only up to
  the deadline, re-checked inside the write transaction. A reload or a
  reconnect reads the session back (answers and remaining time) from the
  server; the browser stores nothing.
- **State is derived:** a submission (`exam_submissions`, at most one per
  session) closes it; otherwise the deadline does (`expired`), and its result
  is the answers saved in time. Reading never writes.
- **Safe repeat submission:** a submit merges the body's answers over the saved
  ones. Repeating it with the same final answers replays the stored result;
  other answers after a submission are `409 already_submitted`; after the
  deadline `409 exam_expired` with the expired result, and nothing is written.
- **Keys stay out until closed:** an in-progress view has questions and
  choices only. Once closed, `result` adds per question the choice, the key,
  the explanation (en/zh), the authored reason for a wrong choice, the
  evidence excerpts and the source (pack, passage, question, `pack_item`,
  content hash).
- **Save a missed point:** the workbench imports the authored passage into
  Reading (an existing call, no provider) and saves a capture whose
  `source_ref` is that same authored `reading_item`; it appears in the
  Mistake Notebook with an authored reference. A duplicate is the existing
  `409 source_already_saved`.
- **Retry a related question:** `POST /exam/sessions/{id}/retries` (closed
  sessions only, `Idempotency-Key`) starts a one-question session of another
  authored question of the same kind from another passage (then the same
  passage), never one already asked in that exam or its retries.
- **Not in the public demo:** the routes are not allowlisted, and the four
  tables must be empty in demo artifacts.

## 5. Knowledge extraction and admission

Knowledge extraction (milestone 10) turns one interaction into durable,
reviewable learning material: zero or more atomic **knowledge units**.

    learning entry (immutable) + current effective analysis
        -> ExtractionSource        (both original data AND effective interpretation)
        -> Extractor               (OpenAI or Anthropic)
        -> validated ExtractionResult (zero or more units; empty is valid)
        -> knowledge_admission_v1  (one machine recommendation per unit)
        -> atomic persistence      (extraction + units + recommendations, versioned)
        -> human admission overrides (append-only, human wins)

A knowledge unit is *a learning objective that actually arose from this
interaction and can later be independently judged or reviewed* — deliberately not
every linguistic fact present in the text, and deliberately the smallest **useful
reviewable** objective rather than the smallest linguistic token (so
`vouloir — présent` is one unit, not one per person/number). Zero units is a
valid, expected outcome.

#### Extraction source: both original and effective

The source combines the immutable entry (original input/context) with its current
effective interpretation, reusing the milestone-5 `ResolveEffective` rules rather
than building a second projection. This is why extraction is gated on eligibility
(below): the effective interpretation must exist and be current.

#### Eligibility is explicit, never automatic

Extraction runs only on an explicit `POST /entries/{id}/extractions`. It is never
triggered as a side effect of entry creation, analysis, feedback, or capture
import. Eligibility maps directly onto the existing resolution states: an entry
is eligible when its current analysis resolves to `unreviewed`, `accepted`, or
`corrected`; an `unanalyzed` entry or a `rejected` current analysis is not
eligible and yields `domain.ErrNotEligible` (`409`). A `corrected` analysis
extracts from the corrected effective values; `accepted`/`unreviewed` use the
current effective values.

#### Immutable, versioned provenance — sufficient to derive staleness later

Each run is a `KnowledgeExtraction{EntryID, Version, SourceAnalysisID,
SourceFeedbackID, Extractor, CreatedAt}`, versioned per entry exactly like
analyses (`MAX(version)+1` inside the insert transaction). It records the precise
analysis and feedback it was derived from, and the repository rejects an
extraction whose provenance is inconsistent (a source analysis from another
entry, or source feedback from another analysis) so a recorded provenance is
always trustworthy. A later analysis or feedback never mutates an existing
extraction — a new run appends a new version.

The source is read before the provider call and no transaction or connection is
held while the provider runs, so the interpretation can move during the call.
The repository therefore also checks *currency* inside the write transaction,
after the ownership checks and before any insert: the source analysis must still
be the entry's latest analysis (by version) and the source feedback must still be
that analysis's latest feedback (by the shared `flh_timestamp_v1` latest-record
ordering; both absent is a match), and that feedback must not be `rejected`.
Otherwise `domain.ErrExtractionSourceChanged` (`409`) discards the result before
anything is written. SQLite serializes writers, so the check and the inserts see
one consistent state. There is deliberately no stored
`stale` boolean and no staleness feature; the recorded
provenance is *sufficient to derive staleness later* by comparing it against the
entry's current effective interpretation, but nothing here computes or exposes
that signal yet.

#### Knowledge kinds are a separate vocabulary

Kinds use a dedicated `fr_l2_knowledge_v1` vocabulary (`vocabulary`, `grammar`,
`morphology`, `orthography`, `pronunciation`, `usage`, `expression`), separate
from the interaction taxonomy `fr_l2_taxonomy_v1`. The two answer different
questions ("what objective arose" vs. "what kind of interaction was this"), so
they are modeled as distinct types with distinct validation.

#### Provider extractors, decoupled configuration

Only semantic provider extractors ship (OpenAI, and Anthropic since R6); there is
no rule-based extractor by design. The OpenAI one closely mirrors the milestone-4
OpenAI analyzer: standard-library HTTP, explicit timeout via context, no retries,
`store:false`, no tools, no conversation state, strict JSON-schema structured
output, bounded error-body reads, and validation of the parsed result before it
is returned. Both decode through one strict contract and the same layout
normalization. Provenance is `openai:<model>:knowledge_extraction_v2` (FLH-095
bilingual statements) or `anthropic:<model>:knowledge_extraction_v2`.
`EXTRACTOR_CONTRACT=knowledge_extraction_v3` (opt-in, R6-EXT-056) sends the v2 instruction plus
classification rules for depuis / pendant (always grammar; one unit for a contrast) with the same output
schema and decoding; provenance then ends in `knowledge_extraction_v3`. v2 stays the default, unchanged.

Extractor selection is a separate `EXTRACTOR_PROVIDER` knob (`disabled` default,
`openai` or `anthropic`; the Anthropic extractor returns the units through one
strict tool, `record_knowledge_units`, with provenance
`anthropic:<model>:knowledge_extraction_v2`), independent of `AI_PROVIDER`, so a deployment may run the
rule-based analyzer and the OpenAI extractor together. When disabled, the factory
returns a nil extractor: the server runs normally and the extraction endpoint
returns `503` — never a silent fallback to another provider.

#### Fixed admission ruleset (`knowledge_admission_v1`)

Admission answers "should this unit currently enter the active learning pool?".
The v1 ruleset is fixed and conservative: it does not learn, generate rulesets,
or change its own thresholds. In output order it emits one recommendation per
unit — `active` (the default for a valid unit), `suppressed` (an **exact
duplicate**: same kind + normalized canonical of an earlier unit in the same
extraction, where normalization is trim + lowercase + collapse-whitespace with
accents preserved — no embeddings, stemming, or semantic similarity), or
`needs_review` (confidence below a single named, documented, non-calibrated
threshold — uncertain cases defer to a human rather than being suppressed). A
suppressed duplicate is still persisted; suppression is a recommendation, not a
deletion.

The extractor's own result validation is stricter still: it *rejects* a result
containing exact-duplicate units (same kind + canonical + statement + example)
rather than silently de-duplicating, so provider output is never quietly
rewritten before storage. The admission ruleset's looser kind+canonical rule then
operates across genuinely distinct units.

#### Human authority, append-only

The machine recommendation is immutable and non-authoritative. A human may append
an `AdmissionOverride` (`active` or `suppressed` with a reason of `mastered`,
`ignored`, or `other`). Overrides never mutate or delete the recommendation; the
full history is preserved (machine recommendation, every override, and the
derived effective state stay distinguishable). The effective state is computed on
read via `ResolveAdmission`, where the latest human override wins. This preserves
exactly the provenance a future milestone would need to analyze machine-vs-human
agreement — though ruleset evolution itself is out of scope here.

#### Persistence and atomicity

Migration `005` adds four tables: `knowledge_extractions`, `knowledge_units`
(`UNIQUE(extraction_id, ordinal)`, `canonical` intentionally **not** unique),
`knowledge_admission_recommendations` (one per unit), and
`knowledge_admission_overrides` (append-only). An extraction, all its units, and
all initial recommendations commit in a single transaction — any failure rolls
back the whole run, so there is never a partially-persisted extraction. Because
both boundary interfaces declare a `Create`, the storage layer splits them into
`KnowledgeRepository` (extraction/units/recommendations) and `AdmissionRepository`
(overrides), sharing the admission-resolution read path.

#### Out of scope (deliberately not built)

Automatic extraction on capture/analysis/feedback; a rule-based semantic
extractor; local models; model routing or cost optimization; ruleset
evolution/proposal/replay/activation; spaced repetition or review scheduling;
mastery probability or automatic mastery detection; CEFR or difficulty scoring;
embeddings, vector search, or semantic duplicate detection; a knowledge or
prerequisite graph; and cross-interaction normalization. The history and
provenance are preserved so these remain possible later. (The
`KnowledgeConcept` aggregation layer is described in
[§6](#6-concepts-identity-membership-and-support).)

## 6. Concepts: identity, membership and support

### 6.1 Membership versus support (canonical summary)

These two ideas are the ones most often confused, so they are stated once here:

- **Membership** — a unit's **CURRENT SAME** membership: at most one Concept per
  unit, held in the mutable `unit_concept_memberships` projection. It is a human
  (or exact-signature automatic) judgment that the unit expresses the same
  learning identity as the Concept. The Knowledge Library calls such a unit
  *filed under* the Concept.
- **Support** — derived at read time, never stored. A unit **supports** a Concept
  only when all three hold: it is a CURRENT SAME member, it belongs to its entry's
  *current* extraction, and its effective admission is `active`.

So a member can fail to support (it comes from an older extraction, or the
learner suppressed it), a Concept with members can be **orphaned**, and history
(`unit_concept_links`), relations (BROADER/NARROWER/RELATED), DISTINCT pairs and
INVALID judgments never confer either membership or support. The rest of this
section gives the detail.

### 6.2 Identity and resolution

A `KnowledgeUnit` is the output of one extraction, so it is
tied to a single extraction of a single entry: re-extract the same entry, or
learn the same objective from a different interaction, and you get a *new* unit
for the *same* underlying thing to learn. A unit is therefore the wrong place to
hang durable learning state (review history, mastery, scheduling).
The durable identity is the **`KnowledgeConcept`** (milestone 10.5, corrected in
10.5.1), kept separate from the evidence that supports it.

    KnowledgeUnit (immutable extraction evidence / candidate)
        -> DeriveCandidateIdentity     (unit -> normalized concept identity)
        -> conservative deterministic resolver (exact signature match only)
        -> KnowledgeConcept (durable learning identity)
             ^ accepted SAME membership links (append-only, superseding)
             ^ current-extraction selection decides which units count as support

#### Two roles, deliberately separated

- A **`KnowledgeUnit` is immutable evidence**: the candidate representation of
  one objective as it appeared in one `KnowledgeExtraction`. Historical units are
  never deleted or rewritten. Its canonical/normalized text is *retrieval
  evidence*, not identity.
- A **`KnowledgeConcept` is the durable learning identity** that future review,
  mastery, and scheduling attach to. Its identity is an explicit, versioned
  schema (`fr_l2_concept_identity_v1`): `target`, `pedagogical_intent`, `scope`,
  and an extensible `identity_features` map. Identity is intentionally **not** a
  large fixed linguistic schema, and it deliberately excludes taxonomy decisions
  (`fr_l2_taxonomy_v1` vs `fr_l2_knowledge_v1` are not reconciled here).

The future Review Engine must target `KnowledgeConcept`, never a raw
`KnowledgeUnit`.

#### Deterministic identity signature

`ConceptIdentity.Signature()` is a canonical JSON encoding of the *normalized*
identity: each field is trimmed, lowercased, and internal whitespace collapsed
(accents preserved), and feature keys are sorted so the signature is independent
of map insertion order. Two different surface wordings that normalize to the same
identity produce the same signature; any difference in `target`,
`pedagogical_intent`, `scope`, or an identity-bearing feature produces a
different one. The signature is the sole basis for automatic equality.

#### Conservative, deterministic resolver (v1)

`ResolveConcept(candidate, matches)` classifies a candidate against the active
concepts sharing its signature and never force-merges:

- **no active concept with that signature** → `no_match` (a human may create a
  concept).
- **exactly one** → `matched` (safe to link SAME automatically).
- **more than one** → `ambiguous` (stays reviewable; never auto-merged).

The resolver is purely deterministic and does **no** embeddings, vector search,
sentence transformers, neural networks, LLM fuzzy matching, semantic similarity,
learned probabilities, `P(SAME)`, or automatic BROADER/NARROWER inference. These
are deliberately deferred until real human resolution labels exist to train and
evaluate against. Ambiguous candidates are surfaced for human review rather than
guessed.

#### Membership vs. relations vs. preferred representation

Three decisions are kept independent:

- **Membership** is a `same` link. A unit has **at most one *current* SAME
  membership**, held in a small mutable projection (`unit_concept_memberships`,
  one row per unit — see milestone 10.5.1). Re-affirming the same membership is
  idempotent; claiming a second, different concept through the SAME endpoint is
  `ErrConceptConflict` (`409`). A human correction that *moves* the membership to
  a different concept is a separate, always-allowed operation (`ReassignSame`);
  see milestone 10.5.1. **`ReassignSame` is the only operation that may move an
  existing current membership.** In particular, `POST /concepts` with
  `link_seed_as_same` only *establishes* membership for an **unresolved** seed
  unit; if the seed unit already has a current SAME membership, creation is refused
  with `ErrConceptConflict` and nothing is persisted — concept creation never gains
  hidden reassignment authority and never implicitly calls `ReassignSame`.
- **Reading current membership** is done through the projection, never by scanning
  the event log. A UI must not infer "which concept this unit belongs to now" from
  the append-only resolution events: a superseded event legitimately keeps
  `status = accepted` (it was accepted at the time it was recorded). The
  authoritative current answer is `unit_concept_memberships`, exposed read-only at
  `GET /knowledge-units/{id}/concept-membership`.
- **Relations** (`broader`, `narrower`, `related`) are recorded for review but
  are **not membership** — they never make a unit a member of a concept and never
  contribute support. `INVALID` is deliberately not a relation. Attempting to
  record `same` through the relation endpoint is rejected (`422`); use the SAME
  endpoint, which carries the membership invariant.
- **Preferred representation** is separate from membership. Accepting SAME does
  **not** auto-set the concept's preferred unit. `SetPreferredUnit` is an explicit
  operation and validates that the chosen unit has an accepted SAME membership to
  that concept (`422` otherwise). Concept IDs are stable when the preferred
  representation changes.

Every resolution decision preserves unit id, concept id, relation, status,
decision source (`resolver:automatic` or `human`), resolver version, an optional
score, structured auditable evidence, and a timestamp. History is strictly
append-only: a decision that replaces an earlier one inserts a **new** event row
carrying a `supersedes_link_id` back-pointer to the row it replaces, and the
earlier row is left byte-for-byte intact (milestone 10.5.1 removed the old
`UPDATE ... SET status='superseded'` rewrite). Which SAME event is *current* is
read from the `unit_concept_memberships` projection, not inferred by scanning
statuses.

#### Current extraction and the active-support invariant

A concept receives **automatic current support** from a unit only when all three
hold: the unit belongs to the entry's *current* successful extraction, its
effective admission state is `active`, and it has an accepted SAME link to the
concept. Historical, superseded, or rejected units never silently enter the
active pool.

"Current extraction" is derived, not a new mutable flag: by default the latest
successful extraction (`MAX(version)`) is current. A **successful zero-unit
extraction is still current** and simply contributes zero units. Because a failed
run persists nothing (milestone 10), it can never displace the last successful
current extraction. An explicit override row (`entry_current_extractions`) lets a
human roll back to an earlier extraction.

**Support is derived at read time, never persisted** (milestone 10.5.1). There is
no stored support flag to keep in sync and no recompute-on-write step: whenever a
concept is read, its supporting units are computed live from the three conditions
above against the *current* state of extraction selection, admission overrides,
and SAME membership. A newer extraction, an admission override, or a SAME
reassignment therefore changes a concept's effective support immediately, with no
separate recompute call.

Concept **lifecycle** and **support** are two separate, deliberately distinct
axes:

- **Lifecycle** is persisted (`knowledge_concepts.lifecycle_state`): `normal` or
  `retired`. `retired` is a sticky human decision.
- **Support** is derived (`supported`/`orphaned`) as described above and is
  **never stored**.

The **effective state** a reader sees combines them: `retired` wins; otherwise a
supported concept reads `active` and an unsupported one reads `orphaned`. An
orphaned concept is never deleted and recovers to `active` automatically if
support returns.

#### Persistence

Migration `006` adds three tables, additively and idempotently:

- `knowledge_concepts` — identity columns, the canonical `signature`, a nullable
  `preferred_unit_id` (FK to `knowledge_units` `ON DELETE RESTRICT`).
- `unit_concept_links` — the append-only membership/relation event log.
- `entry_current_extractions` — the explicit human rollback override
  (`entry_id` PK, FK to `knowledge_extractions` `ON DELETE RESTRICT`).

Migration `007` (milestone 10.5.1) corrects the persistence model without editing
`006`:

- It drops the `one-accepted-SAME-per-unit` partial index on
  `unit_concept_links` (that table is now a pure append-only event log that must
  be free to accumulate superseded events) and adds a `supersedes_link_id`
  self-referential column recording provenance.
- It adds `unit_concept_memberships` (`unit_id` PK, `concept_id`, `link_id`,
  `updated_at`) — the small **mutable projection** holding each unit's single
  *current* SAME membership. This is the authoritative "what is current" table;
  the event log is the immutable "what was decided" history. The uniqueness of
  the current membership is now the `unit_id` primary key of this projection.
- It replaces the `state` column with a persisted `lifecycle_state`
  (`normal`/`retired`) and **removes the stale `state` truth entirely** — support
  is derived at read time, not stored.
- It replaces the `signature WHERE state='active'` partial unique index with a
  **durable-identity unique index on `(identity_schema_version, signature) WHERE
  lifecycle_state != 'retired'`**. Identity is thus owned for the concept's whole
  durable life and is **not released by orphaning** (a temporarily unsupported
  concept still blocks a duplicate), only by explicit retirement.

No embeddings or ML tables are introduced. The repository enforces the same
invariants inside transactions (not relying on indexes alone), and translates the
duplicate-identity case to `ErrConceptConflict`.

The concept, membership and extraction-selection endpoints are listed in
[Appendix A.10](#a10-concepts-membership-and-extraction-selection).

#### Out of scope (deliberately not built)

Any similarity/ML resolution (embeddings, vectors, transformers, learned SAME
probabilities); automatic BROADER/NARROWER inference; forced merging of ambiguous
candidates; review scheduling, mastery, or spaced repetition on top of concepts
(concepts are only the identity those will later attach to); and reconciliation
of the interaction taxonomy with the knowledge-kind vocabulary. These wait until
real human resolution labels exist.

#### Correctness model (milestone 10.5.1)

Milestone 10.5.1 is a correctness patch, not a feature expansion. It fixes six
ways the 10.5 model could drift from its own principles, and it keeps every 10.5
deferral (no embeddings, vectors, neural/LLM resolution, `P(SAME)`, automatic
BROADER/NARROWER inference, review/mastery/scheduling, frontend, or taxonomy
reconciliation). The v1 normalizer is intentionally left as-is; exact
deterministic signature match remains the only automatic SAME condition. The
model now rests on a few sharp distinctions:

- **`KnowledgeUnit` = immutable extraction evidence.** Never deleted or rewritten.
- **`KnowledgeConcept` = durable learning identity.** The thing a future Review
  Engine attaches to — never a raw unit. Its identity is stable for its whole
  durable life, even while it is temporarily unsupported.
- **Resolution history = immutable decision/event log.** `unit_concept_links` is
  append-only; a replacement is a *new* row with a `supersedes_link_id`
  back-pointer, and prior rows are never mutated. Historical evidence is not
  current derived authority.
- **Current SAME membership = derived/current authority.** At most one concept per
  unit, read from the mutable `unit_concept_memberships` projection, correctable
  by a human at any time.
- **Concept support = derived, never persisted.** Recomputed live from current
  extraction + effective admission + current SAME membership on every read, so it
  is never stale.
- **Human correction may supersede any prior machine or human resolution** —
  automatic SAME, a previous human SAME, anything — **without deleting history**.
  `ReassignSame` moves the current membership, appends the superseding event, and
  atomically clears a now-invalid `preferred_unit_id` if the moved unit was the
  old concept's preferred representation.

The six fixes, concretely:

1. **A human can correct a wrong SAME link.** `ReassignSame` moves the unit's
   current membership to another concept even though it already belongs to one.
   The old event stays queryable; the new one supersedes it; affected concepts get
   correct effective support immediately; a stale `preferred_unit_id` on the old
   concept is cleared in the same transaction.
2. **Resolution history is immutable.** No `UPDATE ... SET status='superseded'`
   anywhere; supersession is an append plus a provenance back-pointer.
3. **Support is never stale.** It is derived at read time (see above), not stored,
   so a newer extraction / admission override / reassignment changes it with no
   recompute call.
4. **Identity is not released by orphaning.** Durable-identity uniqueness holds
   across all non-retired concepts, so an orphaned concept still owns its
   signature and a would-be duplicate conflicts (or resolves to the existing one).
5. **Create-concept + seed SAME is atomic** — one repository transaction, all or
   nothing; no transaction logic in HTTP handlers.
6. **`AutoResolve` stays unused publicly** but remains compatible with the
   corrected current-membership model.

## 7. Human annotation

### 7.1 Concept Review workbench

Concept Review (milestone 10.6) is the **human-review workflow** for
`KnowledgeUnit → KnowledgeConcept` resolution. It is deliberately an **annotation /
data-collection instrument**: its purpose is to let a human record high-quality
resolution decisions that can later become ML training data. It is **not** the
Review Engine, mastery, scheduling, or an ML resolver — those remain separate and
deferred. It does not change the semantics above.

**Reading content before a decision (FLH-093).** The unit card and candidate cards
read the existing Knowledge Library projections on demand: a unit's source
(`GET /knowledge-library/units/{id}/source`) and a Concept's preferred unit and
derived current support (`GET /knowledge-library/concepts/{id}`). The browser
labels only `supporting_units` as current support and only counts
filed-but-not-supporting and historical units. These reads create no annotation,
call no provider, and add no endpoint or schema.

**Membership-level clear (`RejectSame`).** The model could express
`unresolved → SAME A` and `A → B` (`ReassignSame`), but not `A → no concept`.
`RejectSame` fills that gap. Given a unit whose current SAME is concept A, in one
transaction it:

- appends an immutable rejection **event** (`relation='same'`, `status='rejected'`,
  `decision_source='human'`, `concept_id = A`) whose `supersedes_link_id` points at
  the in-force SAME event — so the human judgment is preserved as queryable
  **negative evidence**, not represented merely by deleting the projection row;
- removes the unit from `unit_concept_memberships` (clears current membership);
- clears the old concept's `preferred_unit_id` if it pointed at this unit;
- leaves all historical events queryable; the concept's derived support drops on the
  next read.

INVALID is deliberately **not** a `ConceptRelation` (it is not SAME / BROADER /
NARROWER / RELATED). Rejecting a unit that already has no current SAME membership is
a deterministic idempotent no-op (no fabricated event). Exposed at
`POST /knowledge-units/{id}/concept-membership/reject`.

**The complete experimental loop the UI closes:**

    Entry
      -> Analysis / Feedback
      -> EffectiveAnalysis
      -> KnowledgeExtraction
      -> KnowledgeUnit candidate (immutable evidence)
      -> Human Concept Review  (the 10.6 UI)
      -> KnowledgeConcept (durable identity)
      -> resolution labels (append-only events = future training data)

**Frontend (`web/`).** React + Vite + TypeScript, native `fetch`, plain CSS — no
state-management or component framework. Sign-in is optional and enforced by the
server ([§10.3](#103-browser-request-boundary)). In
development the browser talks to the Go backend through a `/api` prefix that the
Vite dev server proxies to `:8080`, so requests are same-origin and **no backend
CORS is weakened**; the proxy strips `/api` before forwarding, so Go routes are
untouched. Run the backend (`go run ./cmd/server`) and the frontend
(`npm run dev` in `web/`) in two terminals — see `web/README.md`.

The UI presents seven human decisions — **SAME, NEW CONCEPT, BROADER, NARROWER,
RELATED, DISTINCT, INVALID** — one reviewable unit at a time ([§7.2](#72-annotation-labels-invalid-and-distinct)). Two invariants matter most:

- **Current membership is read only from `GET
  /knowledge-units/{id}/concept-membership`**, never inferred from the append-only
  events (a superseded event may still read `accepted`). The UI shows *current
  membership* visually distinct from the collapsible *resolution history*.
- **SAME never becomes a hidden reassignment.** When a unit already has a current
  SAME membership and the reviewer picks a different concept, the UI uses the
  explicit `ReassignSame` (`PUT …/concept-membership`); create+seed is used only to
  *establish* membership for an unresolved unit. On a `409` the UI refreshes the
  unit's current membership before offering another action, because authority may
  have changed.

Every decision produces backend data sufficient to later construct training
examples (SAME = positive identity pair; new concept = the candidate didn't match;
BROADER/NARROWER/RELATED = structured non-SAME relations; DISTINCT = an explicit
negative pair; INVALID = negative resolution evidence). The UI ensures the provenance needed later is never discarded; the
read-only dataset export built on it is described in
[§8.1](#81-concept-annotation-dataset-v1).

### 7.2 Annotation labels: INVALID and DISTINCT

Two label kinds have **dedicated, append-only** tables (migration `008`, a
correction after the first Concept Review release showed the earlier labels did
not mean what a later ML pipeline needs). Neither reuses `unit_concept_links`: that
table carries a strict `CHECK` on `relation`/`status`, a self-referential FK, and an
inbound FK from `unit_concept_memberships`, and SQLite cannot `ALTER` a `CHECK` in
place — so a purpose-built table is both safer and more explicit than a rebuild. No
ML, embeddings, or dataset exporter is added; only human judgments are recorded.

**Problem 1 — INVALID meant the wrong thing.** `RejectSame` (above) is a
**membership-level** correction: it only does something when a *current* SAME
membership exists, and for a freshly extracted, never-resolved unit it is an
idempotent no-op. So a human could not label a garbage/invalid candidate that never
had a SAME. The patch adds a distinct **unit-level INVALID judgment**:

- `unit_resolution_judgments` (append-only): `unit_id`, `judgment IN
  ('invalid','restored')`, `decision_source`, optional `note`, structured
  `evidence`, `created_at`. It records "**this KnowledgeUnit is an invalid
  candidate**" without inventing a fake concept id and without being a
  `ConceptRelation`.
- **Effective invalid = the latest judgment** by `(created_at, id)`. INVALID is
  explicit positive evidence, never inferred from the *absence* of a membership
  (absence = unresolved / still reviewable; INVALID = explicitly reviewed and
  rejected — the two stay distinguishable).
- **Reversible**: `restored` withdraws a prior `invalid` and returns the unit to the
  queue; history is never destroyed, so a wrongly-invalidated unit recovers with its
  audit trail intact.
- **Review-queue semantics**: `GET /reviewable-units` now also excludes units whose
  latest judgment is `invalid`. Fresh unresolved → reviewable; INVALID → leaves the
  queue; restored → reviewable again.
- **Kept separate from `RejectSame`.** `RejectSame` remains the membership-level
  "clear the current SAME" action; unit-level `MarkUnitInvalid` is the
  candidate-level judgment. For a unit that *does* currently have a SAME membership,
  `MarkUnitInvalid` uses the **conservative atomic rule (option A)**: it clears the
  current SAME (reusing the reject-event logic, so the cleared membership survives as
  negative evidence) **and** appends the unit-level `invalid` judgment in one
  transaction, so a unit is never simultaneously SAME to a concept and INVALID.
- **API**: `POST /knowledge-units/{id}/invalid` (response carries the recorded
  judgment + effective invalid state + the now-null current membership),
  `POST /knowledge-units/{id}/invalid/restore`, and read model
  `GET /knowledge-units/{id}/invalid` (effective state + full history).

**Problem 2 — distinct negative pairs were lost.** When a reviewer was shown
candidate A and decided the unit was *not* A, nothing recorded that comparison; it
could only be (wrongly) inferred later from the absence of a SAME link. The patch
adds an explicit **DISTINCT** judgment:

- `unit_concept_distinctions` (append-only): `unit_id`, `concept_id`,
  `decision_source`, `resolver_version`, structured `evidence`, `created_at`.
  `DISTINCT(U, A)` = "the reviewer explicitly judged U is **not** the same learning
  identity as concept A" — a real negative pair for future training.
- DISTINCT is **not** a membership, **not** a relation (BROADER/NARROWER/RELATED),
  and **not** INVALID. It **never changes SAME membership**, so the unit stays
  reviewable. This supports the sequence *candidate A shown → DISTINCT A → NEW
  CONCEPT B → SAME U→B*, yielding both a negative `(U, A)` pair and a positive `(U,
  B)` membership. Clicking NEW does **not** implicitly reject the visible
  candidates; only explicit human decisions become labels.
- **API**: `POST /knowledge-units/{id}/concept-distinctions` and
  `GET /knowledge-units/{id}/concept-distinctions`.

**Frontend changes.** INVALID is no longer gated on `membership != null`; it is
always available and calls the unit-level endpoint (`markUnitInvalid`), then removes
the unit from the in-memory queue and advances with no refresh. A new **DISTINCT**
action is enabled when an existing candidate concept is selected; it records the
negative pair and **keeps** the unit in the queue so the reviewer can continue
(pick another concept, create a NEW one, or mark INVALID). The membership-level
`reject` endpoint remains available in the client as `rejectSameMembership`, kept
distinct from the primary INVALID action.

The full label vocabulary the annotation data now distinguishes: **SAME** (positive
identity pair), **DISTINCT** (explicit negative pair), **BROADER/NARROWER**
(structured non-SAME hierarchy), **RELATED** (associated non-SAME), and **INVALID**
(unit-level negative — the candidate should not participate in resolution at all).
The dataset export ([§8.1](#81-concept-annotation-dataset-v1)) consumes the
resulting effective projection without changing these semantics.

### 7.3 Effective annotation

M11-A adds a read-only, deterministic `EffectiveAnnotationSnapshot` for one
KnowledgeUnit. It composes persisted facts without rewriting them:

```text
append-only judgments, distinctions, and concept-link events
                              +
          current unit_concept_memberships authority
                              ↓
               effective annotation snapshot
```

The storage layer only retrieves the latest unit judgment, CURRENT SAME
membership, full unit-scoped concept-link history, and full DISTINCT history. The
application service composes those facts, and a pure domain resolver decides what
is effective. No migration or HTTP endpoint is needed.

- **Status:** the latest unit judgment by `(created_at, id)` determines INVALID.
  INVALID wins and suppresses all SAME, DISTINCT, and relation output. Otherwise a
  row in `unit_concept_memberships` means `resolved`; its absence means
  `unresolved`. A restored unit does not regain a SAME membership cleared during
  invalidation.
- **CURRENT SAME:** `unit_concept_memberships` remains the sole authority. Its
  `link_id` must resolve to an immutable matching `same`/`accepted` event; missing
  or incompatible provenance is reported as corruption instead of guessed or
  repaired. The snapshot retains the membership plus the complete event, including
  decision source, resolver version, evidence, score, and timestamp. Thus a current
  automatic SAME remains distinguishable from human SAME and is not automatically
  declared human-gold.
- **DISTINCT:** only explicit `unit_concept_distinctions` rows qualify. Repeated
  rows collapse to the newest per Concept. CURRENT SAME suppresses DISTINCT for
  that Concept, and any later accepted SAME permanently suppresses an older
  DISTINCT even if SAME later moves elsewhere. A new DISTINCT after that correction
  can become effective again. Equal cross-table timestamps conservatively favor
  SAME. `RejectSame`, candidate display, skipping, relations, and reassignment away
  never infer DISTINCT.
- **BROADER/NARROWER/RELATED:** only accepted, structurally un-superseded relation
  events qualify. Rejected, legacy-superseded, and structurally superseded events
  do not. CURRENT SAME and later affirmative SAME history suppress older relations
  to the same Concept without allowing them to resurrect after reassignment. A new
  explicit relation after the correction can become effective. Existing semantics
  supersede repetitions of the same relation kind only; if different non-SAME
  kinds remain active for one pair, M11-A preserves all of them rather than
  inventing cross-type precedence.
- **Determinism and provenance:** DISTINCT output is sorted by Concept ID then
  event ID; relations by Concept ID, relation kind, then event ID. All emitted
  records retain their persisted IDs, sources, evidence, resolver versions, and
  timestamps so later dataset decisions remain auditable.

This milestone does **not** export CSV/JSONL/Parquet, select human-gold training
labels, split datasets, compute statistics, train or evaluate models, add retrieval
or embeddings, or alter the annotation frontend. Those remain later milestones.

### 7.4 Effective Annotation Inspector

M11-B exposes the existing M11-A projection through two read-only endpoints:
`GET /knowledge-units/{id}/effective-annotation` and `GET
/effective-annotations`. The collection selects every KnowledgeUnit belonging to
each entry's CURRENT extraction, including resolved, unresolved, and invalid units,
while excluding stale historical extraction units. SQLite retrieves unit evidence
and persisted annotation facts; `EffectiveAnnotationService` calls the unchanged
M11-A resolver; transport maps the result to explicit DTOs.

The workbench's Annotation Inspector view loads the effective collection and Concept catalog once,
maps Concept IDs to readable targets with an ID-only fallback, and filters status
and CURRENT SAME source client-side. It performs GET requests only and does not
define, infer, or mutate annotation authority. It is a debugging view for collected
annotation data before dataset-export work; no ML dataset export is included.

### 7.5 Annotation request idempotency

Optional database-global UUID request identities cover DISTINCT and non-SAME
relation POSTs only. Migration 009 adds committed `annotation_operations`
receipts containing canonical semantic payload and the original domain result.
The application supplies the existing human evidence; SQLite transaction-local
annotation helpers preserve existing semantics. A writer lock precedes receipt
lookup; event and receipt commit together. Replay returns the historical result
without reevaluating current state. Conflicting payloads return 409. Receipt
lookup is transport-only wiring through existing browser protection and exposes
no new annotation authority. Unkeyed paths retain their existing contracts.

Concept Review saves only the versioned key/action/target IDs/relation before
sending. Reload restores unresolved operations without writing. **Retry saved
operation** sends that exact payload/key once; editing selection does not alter
it. Unknown keyed operations block new decisions for that unit until confirmed.
A subsequent deliberate decision gets a fresh key. A definite rejection removes
exactly its saved operation, even after leaving Concept Review. An unresolved
operation another tab saved for the same unit is kept unchanged and shown on that
unit only, with the same check/retry controls. Failed browser storage disables
the keyed decisions with an honest notice until an explicit **Recheck browser
storage** succeeds; nothing is resent, and an unreadable saved value must be
removed before the recheck can pass. Clearing storage or changing browser
origin loses recovery identity. After commit/receipt confirmation the browser
refreshes backend authority separately. Multi-tab locking and recovery controls
for units no longer in the review queue are not provided.

The exact contract is [FLH-029](plans/FLH-029-annotation-idempotency.md). The
lost-response analysis that motivated it is in
[FLH-028](validation/FLH-028-review-response-loss.md).

### 7.6 AI-assisted Concept suggestions (FLH-097)

Concept Review has an **AI suggestions** mode beside the unit queue. The owner
explicitly selects a bounded batch of reviewable units and asks the configured
model which **existing** Concept each may belong to. Suggestions are advisory
evidence, stored apart from every authority; only an explicit per-item human
confirmation records a human SAME.

**Generation** (`POST /concept-suggestion-runs`, the only call that may contact
the provider):
- Opt-in with `SUGGESTION_PROVIDER=openai` (default `disabled`), independent of
  the analyzer and extractor, reusing `OPENAI_*`. Generator provenance:
  `openai:<model>:concept_suggestion_v1`. `SUGGESTION_PROVIDER=anthropic` (R6-EXT-061)
  reuses `ANTHROPIC_*` with the same instruction, output (one strict tool,
  `record_concept_suggestions`), validation and failure codes; provenance
  `anthropic:<model>:concept_suggestion_v1`. No fallback between providers, no
  retry, no background work, nothing on startup or on reading.
- A UUID `Idempotency-Key` is required. A committed run under the key is the
  answer for that key: the same `unit_ids` replay it (header
  `Idempotency-Replayed: true`, no provider call, even when the suggester is
  now disabled), **including a failed run**; different `unit_ids` are `409`.
  A second request under a key that this server is still generating is `409`.
  The in-flight slot is taken **before** the key is looked up and released on
  every return, so a same-key request can neither overtake a committing one
  into a second provider call nor stay "in progress" past its own handler
  (FLH-097 follow-up). The slot is per process and in memory; a restart clears
  it.
- Every unit must be reviewable **now** (current extraction, no CURRENT SAME,
  not INVALID); otherwise `422` names it. Nothing is dropped silently.
- **Candidates** (`concept_suggestion_candidates_v1`): from the non-retired
  catalog (orphaned Concepts included), excluding Concepts the unit has a
  recorded DISTINCT with, take exact identity-signature matches first, then
  the existing `bm25_retriever_v1` ranking, deduplicated, at most 5 per unit.
  Each candidate is sent with its identity and up to 2 CURRENT SAME members'
  canonical and statement (preferred unit first). The catalogue and the
  learning database are never sent whole.
- **Limits** (rejected with `422`, never truncated): at most 10 units; unit
  text (canonical + statement + example) at most 1,200 characters; each
  Concept's supplied text at most 800 characters. Output: response body at
  most 64 KiB, reason at most 500 characters.
- A unit with no candidate gets the local outcome `no_candidates` and is not
  sent. If no unit has a candidate, no provider call is made.
- The provider call happens with no SQLite transaction open. Learner text is
  sent only as user-role data with an instruction to ignore instructions in it.
- **Output validation:** exactly one answer per supplied unit; no foreign or
  duplicate unit; `suggested` must name one of **that unit's** supplied
  candidates; `no_suitable_candidate` and `uncertain` name none; a non-empty
  reason. Any violation fails the whole run as `invalid_output`.
- **Failure:** a timeout (`504`), provider error (`502`) or invalid output
  (`502`) stores a **failed run** receipt (code only, no provider body) and
  returns it; no item and no semantic row is written. Retrying means a new,
  explicit request with a new key (**Generate again as a new request**).
- **When a run is stored.** After the provider answers (or fails on its own
  side), the run is committed with a context detached from the request's
  cancellation (bounded to 10 s), so a client that disconnects does not
  discard a possibly billed result. Nothing is stored when the request is
  canceled **during** the provider call (outcome unknown on the provider's
  side), when the server stops before committing, or when the commit itself
  fails (`500`); the key then stays open and a same-key resend may call the
  provider again. Exactly-once provider execution is not guaranteed across a
  crash, a lost commit or two server processes on one database; at most one run
  is ever stored per key.

**Storage** (migration `013`): `concept_suggestion_runs` (key, request unit
ids, status, failure code, generator, candidate policy and limit, whether the
provider was called), `concept_suggestion_items` (unit, entry, source
extraction, the exact candidates with rank, source, signature and target
snapshot, outcome, suggested Concept, reason) and
`concept_suggestion_confirmations`. Rows are written once. A stored suggestion
never creates or reassigns membership, creates a Concept, marks INVALID or
suppressed, sets a preferred unit, or counts as a human label.

**Derived item state** (on read, never stored): `confirmed`;
`no_suggestion` (outcome not `suggested`); `stale` with reasons
`unit_not_in_current_extraction`, `unit_has_current_same`, `unit_invalid`,
`target_retired`, `target_identity_changed` (signature differs from the
recorded candidate) or `target_distinct_recorded`; else `open`. Stored runs stay
inspectable whatever changes later.

**Confirmation** (`POST /concept-suggestion-items/{id}/confirm`, body
`{"concept_id": n}` equal to the suggested Concept):
- One transaction takes the write lock, replays an existing confirmation of the
  item (same event, `Idempotency-Replayed: true`), recomputes every stale
  reason and refuses with `409` and `stale_reasons` if any applies, then
  appends a **human** SAME event through the existing membership path, updates
  the CURRENT SAME projection and stores the confirmation receipt
  (`UNIQUE(item_id)`, `UNIQUE(link_id)`).
- It never reassigns an already-resolved unit; correction stays with the
  existing REASSIGN workflow.
- A confirmation is historical attribution. Its `still_current` (derived on
  read) says whether its event is the unit's CURRENT SAME now. A confirmed
  item whose own SAME is current lists no stale reason; after a later
  correction, a replay returns the original event with `still_current: false`
  and restores nothing.
- The event's evidence is `{"reason":"human_same_ai_suggestion",
  "suggestion_item_id", "suggestion_run_id", "generator", "resolver"}`. It is a
  human decision with AI-assisted provenance: the M11 dataset includes it as
  human SAME, and M12 retrieval evaluation counts it under
  `unclassified_human_same_provenance` instead of as a sample, because the
  candidates were themselves chosen by retrieval.

**Workbench.** Selecting units, opening runs and reading candidates send no
write. **Generate suggestions** stores the key and unit ids in browser storage
(`flh.concept-suggestion-requests.v1`, no text) before sending, and refuses to
send if storage fails. A lost answer is shown as an unknown outcome with
**Check for a stored result** (GET by key), **Send the same request again**
(same key) and **Forget**. Each open item has **Confirm SAME to Concept #n** and
**Leave unused**; leaving records nothing (not DISTINCT, not INVALID). There is
no bulk acceptance. The UI states that candidates were limited, so “no suitable
candidate” is not proof that the catalogue has none.

Contract: [FLH-097](plans/FLH-097-concept-suggestions.md).

## 8. Annotation dataset and retrieval research

These read-only reports turn collected annotations into an auditable dataset and
compare retrieval baselines against human ground truth. None of them writes
annotations or resolves Concepts.

### 8.1 Concept Annotation Dataset v1

M11-C exposes a stable read-only current snapshot through `GET
/annotation-dataset/v1` and `GET /annotation-dataset/v1/export`. The former returns
a `concept_annotation_dataset_v1` JSON envelope; the latter returns the same
application records in the same order as NDJSON, with the schema version repeated
on every line. Neither endpoint mutates data, invokes AI, or makes an annotation
decision.

Dataset composition begins with `EffectiveAnnotationService.ListEffectiveAnnotations`.
Consequently, M11-A remains the only definition of CURRENT SAME, INVALID,
effective DISTINCT, and effective relations, and v1 includes only units from each
entry's CURRENT extraction. The dataset service does not scan link history. It
loads each referenced `KnowledgeExtraction` once per build for `entry_id`, version,
analysis/feedback/extractor provenance and current admission state, and loads each
referenced Concept once per build for its durable human-readable identity and
lifecycle/support snapshot. A missing extraction/unit/Concept reference fails the
whole build closed.

Each record preserves immutable unit evidence, extraction provenance, machine and
effective admission state, the Concept-decorated effective annotation, and a
separate conservative `human_labels` projection:

- Human CURRENT SAME becomes a human SAME label; `resolver:automatic` SAME can
  remain effectively resolved but is not human gold.
- Explicit effective human DISTINCT becomes negative identity evidence.
- Human BROADER/NARROWER/RELATED remain typed relations and are never collapsed
  into DISTINCT.
- Effective human INVALID becomes unit-level exclusion evidence and has no
  pair-level labels.

Records sort by entry ID, extraction version, unit ordinal, then unit ID. M11-C
does not assert `gold`/`training_ready`, create train/validation/test splits,
compute metrics, train a model, or implement candidate retrieval.

### 8.2 Dataset validation and quality report v1

M11-D adds `GET /annotation-dataset/v1/quality`, returning the explicit schema
`concept_annotation_quality_report_v1` for
`concept_annotation_dataset_v1`. `ConceptAnnotationDatasetQualityService` has one
narrow dependency—`AnnotationDatasetV1Reader.ListV1`—which the M11-C service
satisfies. It neither accesses SQLite nor scans append-only annotation history;
M11-A remains the authority and M11-C remains the dataset boundary.

One report build calls `ListV1` once and deterministically computes:

- record, entry, extraction, referenced-Concept, effective-status, admission, and
  resolved-authority counts;
- explicit human SAME, DISTINCT, typed relation, and INVALID inventory, keeping
  `resolver:automatic` SAME out of human supervision;
- sorted distributions for extractor provenance, referenced Concept identity
  schema versions, and resolver versions carried by explicit human pair labels;
- entry grouping and human-SAME Concept grouping statistics that expose leakage
  risk without generating a split.

Structural validation covers record/source/extraction/ordinal consistency,
unique units, resolved/current-SAME consistency, internal membership/decision
links, bidirectional human-label projections, INVALID pair-output suppression,
SAME contradictions, required Concept identity fields, and supported Concepts for
active units with CURRENT SAME. Issues are sorted by fixed severity (error before
warning), then code, entry ID, unit ID, and nullable Concept ID. Provenance buckets
sort by value. No wall-clock generation timestamp is included.

`valid` is true exactly when no error finding exists. Warnings are diagnostic and
do not reject data: v1 warns about an explicit human label on non-active admission
and a human CURRENT SAME pointing to a retired Concept. The endpoint returns HTTP
`200` even when validation produces `valid: false`; only failure to build the
underlying M11-C dataset/report returns a generic HTTP `500`.

This report is descriptive only. It creates no annotation authority, universal
training-eligibility decision, automatic correction, train/test split, retrieval
metric, model, or retrieval implementation.

### 8.3 Retrieval evaluation foundation v1

M12-A introduces a retrieval experiment boundary, not a resolution or annotation
boundary. `ConceptRetriever` accepts an immutable Unit query, a caller-composed
Concept document universe, and a limit, then returns ranked candidates. It has no
repository or mutation capability. The initial `exact_signature_retriever_v1`
returns only complete candidate-identity/Concept-signature equality with score
`1.0`, ranks from one, and breaks ties by Concept ID. It does not call
`AutoResolve` and does not record SAME.

`ConceptRetrievalEvaluationService` depends on four narrow readers/components:

```text
M11-D AnnotationDatasetQualityReader.BuildV1
                         ↓ valid only
M11-C AnnotationDatasetV1Reader.ListV1 ── human CURRENT SAME truth
RetrievalConceptCatalogReader.ListConcepts ── current candidate corpus
ConceptRetriever ── ranked retrieval output only
```

An invalid M11-D report blocks evaluation before the service reads the evaluation
dataset/catalog or calls the retriever. The resulting successful report has state
`blocked_invalid_dataset`, `dataset_valid: false`, null metrics, and an empty
sample array. Warnings do not block. Build failures from quality, Dataset v1,
catalog reading, or retrieval propagate to the HTTP adapter, which returns a
generic `500` without leaking internal errors.

Ground truth is exactly one effective CURRENT human SAME target with a matching
M11-C `human_labels.same`. Automatic SAME, missing SAME, displayed candidates, and
signature equality never create gold relevance. The service parses only
`reason` from the SAME decision's structured evidence:

- `human_same` and `human_same_correction` may be evaluated;
- `seed_unit_same` is excluded because NEW CONCEPT created the target from that
  Unit, so the target did not yet exist at the relevant retrieval moment;
- malformed, missing, or unknown reasons are excluded rather than guessed.

After provenance classification, the sample must have active effective admission,
a non-retired target, and a target present in the current candidate universe.
Exclusion precedence is unclassified provenance, seed creation, non-active
admission, retired target, missing current target, then eligible. Thus eligible
plus exclusions always equals the number of explicit human SAME records.

The candidate corpus is the current `ListConcepts(nil)` result filtered only by
persisted lifecycle: retired Concepts are removed, while normal supported and
normal orphaned Concepts remain. Documents sort by Concept ID before retrieval.
M12-A intentionally asks how each current labeled Unit performs against the
catalog available now; it does not reconstruct point-in-time catalogs, so later
Concepts can be additional competitors.

The `concept_retrieval_evaluation_v1` report, governed by
`concept_retrieval_eval_policy_v1`, requests top five candidates and computes
Recall@1, Recall@3, Recall@5, and mean reciprocal rank for the single human target.
A miss contributes zero; with zero eligible samples every aggregate metric is
`null`, not `0.0`. Samples sort by entry ID then Unit ID and preserve query
evidence, current target identity, human SAME event/reason, ranked retrieval
output, nullable target rank, reciprocal rank, and hit flags. No wall-clock value
is included.

`GET /retrieval-evaluation/v1` exposes that audit read-only. Rankings and scores
are never persisted and create no annotation authority.

Because the exact baseline has no fuzzy, token or semantic behaviour, a human
SAME whose unit wording produces a different signature is an expected baseline
miss, not an error.

### 8.4 Weighted lexical retriever v1

M12-B adds `weighted_lexical_retriever_v1` behind an application-owned
`ConceptRetrieverRegistry`. The empty selector and explicit
`exact_signature_retriever_v1` select the exact baseline; explicit
`weighted_lexical_retriever_v1` selects lexical ranking. The HTTP adapter only
passes the query value to the application service, returns `400` for an unknown
name, and never constructs an algorithm or gains storage capability.

Both retrievers execute the same `concept_retrieval_eval_policy_v1` path after
selection. They therefore share the M11-D validity gate, M11-C human-SAME truth,
seed/provenance/admission/target exclusions, current non-retired candidate
universe, sample ordering and targets, max K of five, and Recall@1/3/5 and MRR
definitions. Only retriever name, candidates, target ranks, and metrics may
differ. This is an experiment-control invariant, not merely a response-shape
convention.

The lexical representation uses normalization version
`concept_lexical_normalization_v1`:

1. Unicode lowercase, canonical decomposition, and combining-mark removal make
   accented and unaccented spellings comparable.
2. Non-letter/non-digit runes create token boundaries; empty and one-rune tokens
   are discarded.
3. There is no stop-word list, stemming, lemmatization, or fuzzy rewriting.
4. Tokens are deduplicated inside each field, then field weights accumulate when
   the same token occurs in distinct fields.

Query canonical and statement weights are `4.0` and `2.0`; candidate intent,
scope, feature keys, and feature values each weigh `1.0`. Candidate target is
omitted because v1 derives it from canonical and including both would double
count the primary evidence. Concept target weighs `4.0`; Concept intent, scope,
feature keys, and feature values each weigh `1.0`. Lifecycle, support, and state
remain metadata and never enter the vector.

The retriever scores the positive weighted vectors with cosine similarity. Empty
or disjoint vectors score zero and are omitted. Positive results sort by score
descending and Concept ID ascending, receive one-based ranks, and are truncated
to the caller's limit. Cosine supplies a transparent, length-normalized baseline
without corpus statistics or training; its score is neither a calibrated
probability nor evidence of SAME. Exact signatures receive no special lexical
boost. Evidence is stable JSON containing the reason
`weighted_lexical_cosine`, normalization version, and unique lexicographically
sorted matched tokens.

Each request scores the small current Concept corpus in memory. Nothing is
persisted, no annotation or membership is written, and no provider is called.
The M12-B algorithm has no IDF, TF-IDF, or BM25 behavior; M12-C adds the separate
BM25 baseline below. Inverted indexes, SQLite FTS, embeddings, vector search,
reranking, fuzzy edit distance, automatic labels, historical-corpus replay, and
frontend work remain outside M12-B. M12-D adds a separate embedding baseline
below without changing this algorithm.

### 8.5 Corpus-aware BM25 retriever v1

M12-C registers `bm25_retriever_v1` alongside the exact and weighted-cosine
retrievers. It implements the unchanged `ConceptRetriever` interface and receives
only one immutable query, the caller-supplied documents, and a limit. It does not
read a repository, SQLite, annotation history, resolver state, or an external
service. `ConceptRetrieverRegistry` remains the algorithm-selection owner;
production composition registers all three algorithms while retaining
`exact_signature_retriever_v1` as the empty-selector default. HTTP still only
passes `?retriever=` and maps an unknown name to `400`.

The retriever reuses `concept_lexical_normalization_v1` exactly. Unlike M12-B's
per-field token sets, M12-C keeps every normalized occurrence. Query fields and
weights are canonical `4.0`, statement `2.0`, and candidate intent, scope, feature
keys, and feature values `1.0` each. Candidate-identity target remains omitted
because canonical is the primary evidence and adding both would double count it.
Document fields are target `4.0` and intent, scope, feature keys, and feature
values `1.0` each. Example, Concept lifecycle/support/effective state, human SAME
target information, human reasons, rank, and evaluation outcomes never enter the
lexical representation.

Field weighting is explicit multiplication, never string or token duplication.
For token `t`, `q_w(t)` is raw query term frequency multiplied and summed over
query field weights, and `tf_w(t,D)` is the equivalent document value. Weighted
document length `|D|_w` is the sum of the relevant field weight for every
normalized token occurrence. For every retrieval call, the supplied corpus alone
defines document count `N`, per-token document frequency `df(t)`, and average
weighted document length `avgdl_w`. Version 1 uses positive Robertson/Sparck Jones
IDF and this score:

```text
IDF(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))

score(D,Q) = Σ[t in Q] q_w(t) * IDF(t) *
             tf_w(t,D) * (k1 + 1)
             -----------------------------------------------
             tf_w(t,D) + k1 * (1 - b + b * |D|_w / avgdl_w)
```

The versioned constants are `k1=1.2` and `b=0.75`; they are conventional defaults
and are not tuned against Dataset v1 labels. `k1` saturates repeated document-term
frequency, `b` normalizes for document length, and IDF reduces the influence of
tokens common throughout the supplied corpus. This is a deliberately small
field-weighted BM25 variant rather than full per-field-normalized BM25F: fields are
combined into one weighted representation before saturation and length
normalization. Empty or degenerate representations produce no result and never a
NaN or infinity.

Positive finite scores sort descending with Concept ID ascending as the stable
tie-break, are assigned one-based ranks, and are truncated to the requested
limit. Evidence is deterministic structured JSON with reason `bm25`, normalization
and parameter versions, corpus/document lengths, unique sorted matched tokens,
and sorted per-token query weight, document frequency, IDF, weighted document TF,
and contribution. This evidence remains retrieval relevance, not a probability,
SAME/DISTINCT label, or resolution decision.

The evaluation service is unchanged. Exact, weighted cosine, and BM25 therefore
share the M11-D validity gate, M11-C CURRENT explicit human-SAME truth, provenance
classification, seed creation exclusion, admission/retired/missing-target
exclusions, current non-retired Concept universe, eligible Units, targets, sample
ordering, maximum K of five, and Recall@1/3/5 and MRR definitions. Only retriever
name, candidates, scores, evidence, target rank/hits, and aggregate metrics can
differ. The quality gate still runs before dataset/catalog reads or BM25 scoring.

Corpus statistics are calculated in memory for each call. M12-C adds no migration,
table, persisted index/statistic/result, cache, SQLite FTS, annotation mutation,
Concept resolution, reranker, parameter learning, or frontend behavior. Its BM25
algorithm performs no embedding/model/provider work; M12-D adds that separate
baseline below.

### 8.6 Semantic embedding retriever v1

M12-D adds `embedding_retriever_v1` as the semantic baseline after exact identity
(M12-A), weighted lexical cosine (M12-B), and corpus-aware BM25 lexical retrieval
(M12-C). It implements the unchanged `ConceptRetriever` contract. Semantic
inference is isolated behind one small application-owned, batch-oriented boundary:

```go
type EmbeddingProvider interface {
    Name() string
    Embed(ctx context.Context, texts []string) ([][]float64, error)
}
```

The retriever owns semantic-text construction, vector validation, cosine scoring,
evidence, result limits, and stable ordering. The provider owns only text-to-vector
inference and its provider/model provenance name. One retrieval sends a single
combined batch in deterministic `query, Concept documents...` order, rather than
making one remote call per Concept. The provider has no repository, SQLite,
annotation-history, lifecycle-policy, human-label, target, or metric access.

#### Versioned semantic representation

`concept_embedding_text_v1` is deterministic compact JSON rather than prompt-like
prose. The query representation contains canonical, statement, nullable example,
candidate-identity target, pedagogical intent, scope, and identity-feature
key/value pairs. The document representation contains target, pedagogical intent,
scope, and feature pairs. Feature keys sort lexicographically before serialization.
IDs, signatures, identity-schema versions, lifecycle/support/effective state,
human SAME/DISTINCT labels, annotation reasons, target rank, hit flags, and metrics
are excluded. Consequently, query text derives only from Unit evidence, document
text only from Concept representation, and evaluation truth is inaccessible while
embedding and ranking.

#### Vector validation, ranking, and evidence

Cosine similarity is evaluated only for non-empty, equal-dimensional vectors with
finite components. A zero-norm vector and non-positive similarity yield no
candidate. An empty vector, dimension mismatch, non-finite component, or incorrect
provider batch count fails the retrieval request instead of creating a partial or
fabricated ranking. Positive candidates sort by score descending and Concept ID
ascending, receive one-based ranks, and are truncated to the requested limit.

The score is semantic relevance, not a calibrated probability or proof of SAME.
There is no automatic similarity threshold, annotation, resolution, or fallback.
Stable structured JSON evidence records `reason: "embedding_cosine"`, the
provider/model name, `concept_embedding_text_v1`, cosine similarity, and vector
dimension. It never contains raw vectors or human truth.

#### Composition and provider operation

Embedding configuration is independent of `AI_PROVIDER` and
`EXTRACTOR_PROVIDER`. `EMBEDDING_PROVIDER=disabled` is the default and requires no
model, credential, GPU, or embedding service. In that mode production composition
does not register `embedding_retriever_v1`; explicit semantic selection therefore
uses the registry's existing HTTP `400` unknown-retriever behavior. When
`EMBEDDING_PROVIDER=http`, production registers all four retrievers while the
empty selector still defaults to `exact_signature_retriever_v1`.

The HTTP adapter sends one OpenAI-compatible batch to
`<EMBEDDING_BASE_URL>/embeddings` using `EMBEDDING_MODEL`, optional bearer
`EMBEDDING_API_KEY`, and `EMBEDDING_TIMEOUT`. It reconstructs response order from
explicit provider indexes and validates exact count, uniqueness, dimensions, and
finite values. Provider timeouts map to a secret-safe HTTP `504`; other provider
unavailability maps to `502`. Neither case falls back to exact, lexical, or BM25.

#### Experiment control and operational scope

Exact, weighted lexical, BM25, and semantic evaluations use the same unchanged
evaluation service. They share the M11-D validity gate, M11-C CURRENT explicit
human-SAME truth, provenance classification, seed/admission/retired/missing-target
exclusions, current non-retired candidate universe, eligible Units, targets,
sample ordering, maximum K of five, and Recall@1/3/5 and MRR definitions. Only
retriever/provider-owned candidates, scores, evidence/provenance, target ranks and
hits, and resulting metrics may differ. Frozen-vector tests enforce this boundary
and deterministic ranking; they are architecture tests, not evidence about any
real embedding model's quality.

The small current evaluation corpus is embedded at request time. M12-D adds no
migration, vector persistence/cache/database, ANN/HNSW/FAISS index, hybrid fusion,
reranker, cross-encoder, LLM judge, learned SAME classifier, calibrated threshold,
training, local runtime, model weights, GPU detection, or NAS inference
requirement. A remote API, rented GPU, or a service hosted on an RTX 4070
workstation can implement the same boundary; local-inference optimization remains
deferred.

FLH-040 later added a separate, persistent index for user-facing search
([§9.3](#93-optional-semantic-search-flh-040)). This evaluation retriever is
unchanged: it still embeds its corpus per request and never reads that index.

### 8.7 Retrieval baseline comparison v1

M13-A0 is the first experiment-analysis layer after M12's four individual
retrieval baselines. `ConceptRetrievalComparisonService` depends only on the
existing evaluation capability:

```text
ConceptRetrievalComparisonService.BuildV1
                    │ fixed v1 order
                    ▼
ConceptRetrievalEvaluationService.BuildV1WithRetriever
                    │
       exact → weighted lexical → BM25 → embedding
```

The comparison service neither receives repositories nor implements retrieval,
truth selection, exclusions, candidate-universe construction, Recall, or MRR. It
invokes the detailed M12 contract for each fixed name and copies only shared
population metadata plus each report's state and top-level metrics into schema
`concept_retrieval_comparison_v1`. `GET /retrieval-comparison/v1` exposes this
compact report; `GET /retrieval-evaluation/v1?retriever=...` remains the owner of
full per-sample audit output.

Rows have deterministic order: exact signature, weighted lexical cosine, BM25,
then embedding. The first three baselines are required. The embedding baseline is
optional in production: only `ErrUnknownConceptRetriever` for that fixed name is
converted to explicit state `unavailable` with null metrics. A configured
embedding provider is evaluated normally, and its timeout/unavailable errors
propagate to the existing secret-safe HTTP `504`/`502` mappings. No other
retriever is substituted and the embedding row is never omitted.

Before returning a comparison, every evaluated report must agree on evaluation
schema and policy, state, dataset validity, candidate universe, complete sample
inventory and exclusions, and the ordered sample identities: Unit, Entry,
Extraction, query, target Concept, human-SAME event, and provenance reason.
Retriever-owned candidates, ranks, hits, and metrics are intentionally excluded
from that equality check. Any population mismatch returns an internal consistency
error and the HTTP layer emits a generic `500`; the service never selects one
population or combines incompatible metrics.

An invalid M11-D dataset still produces the M12-owned successful
`blocked_invalid_dataset` reports. The comparison preserves that top-level and
per-row state with null metrics. Each underlying M12 call stops at its quality
gate before dataset/catalog reads or retriever execution; warnings remain
non-blocking.

M13-A0 is read-only and request-scoped. It adds no persistence, migration, result
history, cache, retriever, hybrid/fusion algorithm, reranker, significance test,
confidence interval, subgroup analysis, error taxonomy, chart, frontend,
annotation authority, or Concept-resolution behavior.

### 8.8 Interpreting comparisons

Retrieval uses the current non-retired Concept catalog rather than a historical
catalog reconstruction. Rankings and metrics are evidence only: they never
create SAME/DISTINCT labels or resolve Concepts. With embeddings disabled, the
comparison truthfully includes an `unavailable` semantic row while the local
baselines continue to work.

The retrievers share the same evaluation population, but the semantic
representation also includes the query example and candidate-identity target;
the lexical/BM25 query representation does not. The comparison is therefore not
a scorer-only ablation over perfectly matched evidence.

### 8.9 Experiment Dashboard

The workbench has a read-only view, **Experiment
Dashboard**, beside Concept Review and Annotation Inspector. It reads only:

- `GET /annotation-dataset/v1/quality` for M11-D structural validity, error and
  warning counts, dataset totals, human SAME/DISTINCT/INVALID inventory,
  unlabeled unresolved records, and human-versus-automatic SAME authority;
- `GET /retrieval-comparison/v1` for the fixed backend-ordered exact, weighted
  lexical, BM25, and embedding rows with state, Recall@1/3/5, and MRR.

Non-null retrieval metrics are formatted consistently as percentages. Null
metrics remain visibly distinct as `—`; an unavailable embedding row is retained,
and `blocked_invalid_dataset` is shown rather than reinterpreted. The two sections
load independently, so one successful report remains useful if the other request
fails.

This dashboard is a presentation-only view. It does not fetch detailed per-sample
evaluations, recompute validity, eligible samples, Recall, or MRR, select or run a
retriever independently, configure an embedding provider, write annotations, or
create Concept-resolution authority. M11-D and M13-A0 remain the sources of truth.

## 9. Knowledge Library

`KnowledgeLibraryService` is a read-only composition over existing authority. It
holds only read interfaces, so it cannot write:

- Concept storage: list, get, current membership, active support units, unit
  lookup, current-extraction selection;
- extraction, entry, analysis and feedback reads;
- the M11-A effective annotation snapshot.

It adds no table, migration, index or provider. Three GET routes expose it:

- `/knowledge-library/concepts` for search and browse;
- `/knowledge-library/concepts/{id}` for Concept detail;
- `/knowledge-library/units/{id}/source` for unit provenance.

They are available at the root and under `/api` through the existing workbench
prefix and browser boundary.

### 9.1 Search contract and limitations

Search is deterministic keyword matching, kept separate from the
[§8](#8-annotation-dataset-and-retrieval-research) experiment retrievers. It
reuses only the `concept_lexical_normalization_v1` tokenizer, and every query
token must be a prefix of some token in the searched fields (AND semantics).

- **Fields.** It searches Concept target, intent, scope and identity features,
  plus the wording of units that hold the Concept's CURRENT SAME membership.
  Membership is not support: a member from an older extraction or with
  suppressed admission still matches, and the result says it matched through
  member wording. Former members (reassigned, rejected or INVALID),
  relation-only units, source records and analyses are not searched.
- **Matching.** Accents and case are ignored, and each word must match the start
  of a word. It is deterministic keyword matching only, with no semantic
  retrieval.
- **Ordering.** Identity matches come before unit-wording matches. Then active
  comes before orphaned and retired, then target, then id.
- **Limits.** 20 results by default, at most 50. A query is at most 200 bytes
  and 8 terms.

Known limitations:

- Prefix matching only: no stemming, synonyms, typo tolerance or semantic
  retrieval in keyword mode. The optional semantic and hybrid modes are
  separate endpoints ([§9.3](#93-optional-semantic-search-flh-040),
  [§9.4](#94-explicit-hybrid-search-flh-071)). One-character words such as « à » or « y » cannot be searched.
- Entry text and analyses are not searched here; the question form has its own
  lookup over entry text ([§3.10](#310-earlier-question-lookup-flh-158)).
- Each request scans all Concepts and derives support per Concept; there is no
  index. This is adequate at personal scale, not for a large library.
- DISTINCT pairs are not listed on the Concept page.
- Of the library's own state only the keyword search is in the address
  (`#/library?q=…&state=…`, [§10.4](#104-workbench)), so a search survives a
  reload and can be bookmarked; the open Concept does not.

### 9.2 Concept detail and source view

**Concept detail** places each unit in one section, by priority:

1. supporting (from `ActiveSupportUnitIDs`);
2. current SAME member that does not provide support (projection-based, with the
   extraction and admission facts that explain why);
3. current effective relation (M11-A, current-extraction units that are not
   INVALID);
4. historical.

History is labelled as such and never shown as current authority.

**Source view** resolves the interpretation the extraction used: its
`source_analysis_id` with `source_feedback_id`, through `domain.ResolveEffective`.
It reports the entry's latest analysis separately, so later reinterpretation is
visible without rewriting provenance.

The workbench tab stays mounted while hidden, so the query and open screen
survive view switches. There is no router library: sections have URL fragments
and the keyword search is part of the library's own
(§[10.4](#104-workbench)). See
[FLH-034](plans/FLH-034-knowledge-library.md).

The workbench wording is plain English: a CURRENT SAME member is shown as a
unit *filed under* the Concept, and support as *currently supporting* it
([§6.1](#61-membership-versus-support-canonical-summary)). The synthetic demo
fixture and walkthrough are in [DEMO.md](DEMO.md).

**Recall practice (workbench only).** A private Concept detail can start a
session-only recall practice. It is a browser view over the two GETs above,
with no route, schema or provider of its own:
- candidates are the detail's `supporting_units`, each re-checked through its
  source read (current extraction, active admission, not INVALID, still filed
  under this Concept);
- the learner chooses the questions, and each answer is revealed only on request;
- attempts and self-checks stay in component state and are never sent or
  stored.

**Across Concepts.** The Knowledge Library's keyword results also let the learner
tick two to five Concepts (not retired ones) and start one session over them. It
uses the same two GETs and adds no route, migration or storage: each Concept's
`supporting_units` (the first 5 per Concept) are re-checked through the unit's
source read as above; a unit listed by two chosen Concepts is offered once; at
most 5 questions in all, none preselected; cards alternate between the Concepts
in a fixed order (no randomness); the Concept is named only after the reveal; a
Concept or a source that cannot be read is listed apart and does not stop the
other cards.

The public demo does not render it. Behaviour is in
[web/README.md](../web/README.md) (*Recall practice*).

### 9.3 Optional semantic search (FLH-040)

An explicit **Semantic** mode in the Knowledge Library ranks Concepts by
embedding similarity to a free-text query. It is off by default
(`SEMANTIC_SEARCH=disabled`) and never replaces or silently falls back to
keyword search. Operator procedures, recovery steps and a code walkthrough are
in [SEMANTIC_SEARCH.md](SEMANTIC_SEARCH.md); the contract is:

- **Authority.** SQLite remains the only authority for Concepts, membership,
  support and history. One Qdrant instance holds a disposable, rebuildable
  vector index. Search never writes annotations, memberships or index state.
- **Indexed document.** The existing `concept_embedding_text_v1` Concept
  document: deterministic JSON of the Concept's target, pedagogical intent,
  scope and sorted identity features. No unit, history or source text is
  indexed. Its content hash is SHA-256 of that text.
- **Reusable embeddings.** `semantic_embedding_cache` (migration `010`) keys
  each stored float32 vector by content hash, representation, the
  operator-declared `EMBEDDING_MODEL_ID` and `EMBEDDING_DIMENSIONS`. The provider
  display name is not an identity. Unchanged documents are never re-embedded,
  across runs, restarts and rebuilds.
- **No mixed vector spaces.** A space's name is derived from (representation,
  model identity, dimensions), and each of its physical collections is named
  after it, so a model or representation change uses a new space. Every point
  also carries that identity in its payload, and search drops any hit from
  another space.
- **Explicit operations.** The `semantic-index` CLI runs `build`, `sync`,
  `rebuild` and `status`. There is no background worker, no indexing during
  browsing and no automatic retry. Work is sequential in bounded batches
  (`SEMANTIC_BATCH_SIZE`, default 32, at most 256) and every call takes the
  caller's context, so SIGINT/SIGTERM stops it.
- **Run serialization and publication (FLH-042).**
  - **Lease.** A run first takes the space's lease in SQLite (120 s, renewed at
    every step). Another run is *busy* (CLI exit `4`) unless the lease expired
    or the operator passes `-takeover`.
  - **Private collection.** The run writes only into its own new physical
    collection (`<space>_r<run>`), filled from the embedding cache, and never
    mutates a collection another run created or published.
  - **Gates.** Before every vector mutation and bookkeeping write it re-checks
    the lease. Every bookkeeping write is a *fenced* transaction whose first
    statement matches only while the run holds the lease.
  - **Publication.** After catching up with source changes (at most twice) and
    verifying its own collection completely, the run switches
    `semantic_index_spaces.published_collection` in one fenced transaction. That
    is the only way to change what search reads.
  - **Superseded runs.** They stop at their next gate (exit `3`), and their
    writes can reach only their own unpublished collection.
  - **No provider or Qdrant call happens inside a SQLite transaction.** **No
    atomicity across SQLite and Qdrant is claimed:** the fenced switch is the
    single publication point, replaced collections are deleted afterwards (or
    left recorded as `retired` for the next run), and search re-reads every hit.
- **Run history versus verified health.** `semantic_index_spaces` records the
  publication and the last run's outcome (`published`, `verified_unchanged`,
  `failed`, `interrupted`, `sources_changed`); that is history, not health.
  `semantic-index status` computes health live from the full Qdrant inventory:
  - collection shape (vector size, cosine distance);
  - every point's id, payload identity and content hash, and its vector against
    the cached embedding;
  - missing and extra ids.

  The point count alone is never accepted. `sync` runs that verification first:
  if healthy it writes nothing, otherwise it republishes from the cache. That
  repairs a missing point, a point replaced with the count preserved, stale or
  foreign payloads, a wrong shape and a lost collection.
- **Search.** The query (the trimmed text inside the
  `concept_search_query_v2` envelope; `v1` is the earlier, unwrapped form) is
  embedded once and never stored. Qdrant returns up to four times the page size (at most
  200) hits; each is re-read against SQLite and dropped if its Concept no longer
  exists, its document hash is stale, its payload belongs to another space, or
  its similarity is not positive. The `state` filter (all/active/orphaned/
  retired, as in keyword mode) applies to current facts. Dropped hits are counted
  in the response and never replaced by other candidates. Similarity is cosine
  similarity — evidence, not a probability or a SAME judgment.
- **Failures are explicit.** Not configured → `503`; nothing published, the
  published collection missing, or an incompatible shape → `409`; provider or
  Qdrant timeout → `504`, unavailable or malformed output → `502`. Search queries
  the published collection; if a publication replaced it meanwhile, search
  re-reads the pointer and retries once. The response (schema v2) reports
  publication and last-run history with `health_verified: false` and never
  presents stored run state as verified completeness.

Deterministic fake-embedding tests prove these mechanics only. No real model's
semantic quality or Recall@K/MRR improvement has been measured.

### 9.4 Explicit hybrid search (FLH-071)

A third, explicit **Hybrid** mode fuses the two production searches above. It
was authorized narrowly. It is not a resolver, reranker, RAG or automatic
SAME, and it uses no §8 evaluation retriever, dataset or label. Contract:
[plan](plans/FLH-071-hybrid-concept-search.md).

- **Availability.** `GET /knowledge-library/hybrid-search` is wired only when
  semantic search is (`SEMANTIC_SEARCH=qdrant`); otherwise it answers `503`.
  Keyword and semantic routes, schemas and defaults are unchanged.
- **Candidates.** Each component is run once with `limit = depth`, and both
  receive the same `q` and `state`.
  - **Order:** keyword runs first (no provider), so an invalid query never
    reaches the embedding provider.
  - **Depth:** default 50, `limit ≤ depth ≤ 50`; the displayed `limit`
    defaults to 20.
  - **Keyword ranks:** the keyword order of §9.1 (tier, state, target, id),
    matched by token prefix with AND semantics, cut at depth. That order is
    not a relevance score, and keyword reports no numeric score.
  - **Semantic ranks:** §9.3 search with `k = min(4 × depth, 200)` against
    one publication, with all its re-checks.
- **Fusion (`concept_hybrid_rrf_v1`).** Reciprocal rank fusion by Concept ID:
  `Σ w/(60 + rank)` with fixed, equal weights (1, 1), not tuned against any
  labels.
  - A Concept absent from a component contributes nothing for it.
  - A duplicate id within one component keeps its first rank and is counted.
  - Ties sort by Concept ID ascending.
  - The fused score is not a probability or a relevance estimate and is
    comparable only within one response.
- **Authority.** After both components, the Concepts are read once more.
  - A fused Concept is dropped and counted if it no longer exists, no longer
    passes the state filter, or its identity or state differs from the
    version a component ranked (`changed_during_search`).
  - Dropped Concepts are never replaced.
  - Semantic search's own drops (missing, stale, incompatible, non-positive,
    state) are reported unchanged.
- **One publication.** The semantic component is a single search, so all
  semantic evidence comes from one physical collection, reported in
  `components.semantic.index`. Hybrid adds no retry beyond semantic's one
  replacement retry; a second replacement fails.
- **Failures.** Any semantic failure fails hybrid with the semantic status
  codes. There is no keyword-only answer, no document embedding during search
  and no index build.
- **Read-only.** The service holds only the two searchers, a Concept lister
  and the count summarizer.

**Comparing the modes later.** A human-reviewed query set (free-text queries,
each with the Concept ids a person judged relevant) can be run through all
three modes on one database and publication with fixed parameters, reporting
Recall@k, MRR and per-query overlap. Such a set is evaluation data only: it
never creates CURRENT SAME, DISTINCT or relations, and M11-C human SAME stays
the only annotation truth. No such comparison has been run, and no relevance
improvement is claimed.

## 10. Runtime, configuration and the HTTP boundary

### 10.1 Process and serving

`cmd/server` loads configuration, opens SQLite (creating the file and its
directory on first run), applies pending embedded migrations (a database that
holds learner data only behind the backup gate of
[§11](#11-persistence-migrations-and-recovery)), wires repositories,
providers and services, and serves HTTP with graceful shutdown on SIGINT/SIGTERM.

To serve the built workbench from the same server, without the Vite dev server,
build it and pass `-web-dir`:

```bash
cd web && npm ci && npm run build && cd ..
go run ./cmd/server -web-dir web/dist
```

`/` then serves the workbench, `/assets/...` its built files, and `/api/...` the
API with the prefix stripped (what the workbench calls). Every existing API
route keeps its root path, so curl and the capture CLI are unchanged. Without
`-web-dir` the server is API-only.

`/healthz` is liveness only and does not touch the database. `/readyz` is
readiness, bounded to 2 seconds. For the private service it checks that SQLite
answers and accepts a write statement: `DELETE FROM schema_migrations WHERE 0`
(no row) inside `BEGIN IMMEDIATE` … `ROLLBACK`, on a connection with no busy
wait. Nothing is written, and a lock held by another writer counts as writable.
`BEGIN IMMEDIATE` alone is not enough, because in WAL mode it succeeds on a
read-only database. It answers `200` or
`503 {"status":"not_ready"}` without error details, adding the fixed
`"reason":"storage_read_only"` when the database opened read-only. The public
demo keeps a ping of its immutable artifact database.

Every response of the private service carries a random `X-Request-Id`. A
response with status 500 or more also writes one log line:
`request failed: status=… method=… route="<pattern>" duration_ms=… request_id=…`.
It names the route pattern, never path values, the query, a body or a header
(`internal/transport/http/request_log.go`).

### 10.2 Configuration

Configuration comes from the process environment and an optional `.env` file in
the server's working directory (see [.env.example](../.env.example)). A variable
already present in the process environment wins over `.env`, even when empty;
empty values behave as unset. Defaults work out of the box:

| Variable             | Default                     | Description                                   |
| -------------------- | --------------------------- | --------------------------------------------- |
| `PORT`               | `8080`                      | HTTP listen port                              |
| `LISTEN_HOST`        | _(empty: all interfaces)_   | Optional IP literal to bind, e.g. `127.0.0.1`; hostnames are rejected |
| `DB_PATH`            | `data/app.db`               | SQLite database file path; must not contain `?`, `#` or a `%XX` escape such as `%41` (the server refuses to start rather than open another file) |
| `HTTP_READ_TIMEOUT`  | `10`                        | Read timeout (seconds)                        |
| `HTTP_WRITE_TIMEOUT` | `10`                        | Write timeout (seconds)                       |
| `AI_PROVIDER`        | `rule-based`                | Analyzer provider: `rule-based`, `anthropic` or `openai` (no `disabled`) |
| `EXTRACTOR_PROVIDER` | `disabled`                  | Knowledge extractor: `disabled`, `anthropic` or `openai` |
| `EXTRACTOR_CONTRACT` | `knowledge_extraction_v2`   | Extraction contract: `knowledge_extraction_v2` or `knowledge_extraction_v3` (depuis/pendant rules) |
| `SUGGESTION_PROVIDER` | `disabled`                 | Concept suggester (FLH-097): `disabled`, `openai` (reuses `OPENAI_*`) or `anthropic` (reuses `ANTHROPIC_*`, R6-EXT-061) |
| `LISTENING_PROVIDER` | `disabled`                  | Listening exercise generator ([§4.3](#43-listening-lessons-exam-listening-lesson-v1)): `disabled` or `openai`; reuses `OPENAI_*` |
| `READING_PROVIDER`   | `disabled`                  | Reading exercise generator ([§4.5](#45-exam-reading-v1)): `disabled`, `openai` (reuses `OPENAI_*`) or `anthropic` (reuses `ANTHROPIC_*`); authored examples work without it |
| `WRITING_PROVIDER`   | `disabled`                  | Writing feedback generator ([§4.6](#46-exam-writing-v1)): `disabled`, `openai` (reuses `OPENAI_*`) or `anthropic` (reuses `ANTHROPIC_*`, R6-EXT-063); tasks and drafts work without it |
| `SPEAKING_PROVIDER`  | `disabled`                  | Speaking feedback generator ([§4.7](#47-speaking-v1)): `disabled`, `openai` (reuses `OPENAI_*`) or `anthropic` (reuses `ANTHROPIC_*`); recording and typed transcripts work without it |
| `SPEAKING_TRANSCRIPTION_PROVIDER` | `disabled`     | Speaking transcription ([§4.7](#47-speaking-v1)): `disabled`, `openai` (reuses `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_TIMEOUT`) or `local` (the local service, `tools/speaking`; no key); sends one take's audio per explicit request, never stores it |
| `SPEAKING_TRANSCRIPTION_MODEL` | _(none)_          | Required for `openai` transcription (the operator's transcription model, e.g. `gpt-transcribe`) and for `local` (the service's `deployment_id` from `GET /manifest`) |
| `SPEAKING_TRANSCRIPTION_BASE_URL` | _(none)_       | Required for `local`: the service's http(s) base URL, e.g. `http://127.0.0.1:8765/v1` (loopback or a private address) |
| `SPEAKING_TRANSCRIPTION_TIMEOUT` | `60`            | `local` only: seconds for one transcription request; keep it below `HTTP_WRITE_TIMEOUT` |
| `LISTENING_PLAYLIST_SOURCE` | `disabled`           | Daily Listening playlist ([§4.4](#44-daily-listening-pull-prepare-notify)): `disabled` or `youtube` |
| `LISTENING_PLAYLIST_ID` | _(none)_                 | Required for `youtube`: the playlist ID |
| `YOUTUBE_API_KEY`    | _(none)_                    | Required for `youtube`; sent only in the `X-Goog-Api-Key` header; never logged |
| `YOUTUBE_API_BASE_URL` | `https://www.googleapis.com/youtube/v3` | YouTube Data API base URL; https, or plain http only for a loopback test server |
| `YOUTUBE_TIMEOUT`    | `10`                        | Per-request playlist timeout (seconds) |
| `LISTENING_PLAYLIST_MAX_ITEMS` | `50`              | Entries read per pull, 1–200 (50 per request) |
| `LISTENING_AUTO_PREPARE` | `disabled`              | `daily`: a pull prepares at most one lesson per local day; requires `LISTENING_PROVIDER=openai` |
| `LISTENING_TIMEZONE` | `UTC`                       | IANA zone whose calendar day the cap counts |
| `LISTENING_NOTIFY`   | `disabled`                  | `telegram`: announce a lesson a pull prepared; requires `LISTENING_AUTO_PREPARE=daily` |
| `TELEGRAM_BOT_TOKEN` | _(none)_                    | Required for `telegram`; never logged |
| `TELEGRAM_CHAT_ID`   | _(none)_                    | Required for `telegram`: a numeric chat ID or `@channel` |
| `TELEGRAM_API_BASE_URL` | `https://api.telegram.org` | Bot API base URL; https, or plain http only for a loopback test server |
| `TELEGRAM_TIMEOUT`   | `10`                        | Send timeout (seconds) |
| `OPENAI_API_KEY`     | _(none)_                    | Required for `openai`; never logged           |
| `OPENAI_MODEL`       | _(none)_                    | Required for `openai`; the model to use       |
| `OPENAI_BASE_URL`    | `https://api.openai.com/v1` | API base URL (override for gateways/testing)  |
| `OPENAI_TIMEOUT`     | `8`                         | Per-request provider timeout (seconds)        |
| `ANTHROPIC_API_KEY`  | _(none)_                    | Required for `anthropic`; sent as `x-api-key`; never logged |
| `ANTHROPIC_MODEL`    | _(none)_                    | Required for `anthropic`; the model to use (no default) |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | API root; `/v1/messages` is appended          |
| `ANTHROPIC_TIMEOUT`  | `8`                         | Per-request provider timeout (seconds)        |
| `ANTHROPIC_WORKSPACE_ID` | _(none)_                | Optional; sent as `anthropic-workspace-id` (keys not bound to one workspace) |
| `ANTHROPIC_EFFORT`   | _(none)_                    | Optional `output_config.effort`: `low`, `medium`, `high`, `xhigh`, `max` |
| `EMBEDDING_PROVIDER` | `disabled`                  | Semantic retrieval provider: `disabled` or `http` |
| `EMBEDDING_MODEL`    | _(none)_                    | Required when embedding provider is `http`    |
| `EMBEDDING_BASE_URL` | _(none)_                    | Required OpenAI-compatible API base for `http` |
| `EMBEDDING_API_KEY`  | _(none)_                    | Optional bearer token; never logged           |
| `EMBEDDING_TIMEOUT`  | `8`                         | Per-request embedding timeout (seconds)       |
| `SEMANTIC_SEARCH`    | `disabled`                  | Persistent semantic index: `disabled` or `qdrant` (needs `EMBEDDING_PROVIDER=http`) |
| `QDRANT_URL`         | _(none)_                    | Required for `qdrant`; absolute http(s) URL of one Qdrant instance |
| `QDRANT_API_KEY`     | _(none)_                    | Optional; never logged                        |
| `QDRANT_TIMEOUT`     | `5`                         | Per-request Qdrant timeout (seconds)          |
| `QDRANT_COLLECTION_PREFIX` | `flh_concepts`        | Collection name prefix (letters, digits, `_`, `-`) |
| `EMBEDDING_MODEL_ID` | _(none)_                    | Required for `qdrant`: explicit model and deployment identity keying cached vectors |
| `EMBEDDING_DIMENSIONS` | _(none)_                  | Required for `qdrant`: vector dimensions (1–8192) |
| `SEMANTIC_BATCH_SIZE` | `32`                       | Documents per provider/Qdrant call (1–256)    |

<!-- doc-facts:allow defaults "127.0.0.1:8765": the local transcription service (tools/speaking), not this server -->

`EXTRACTOR_PROVIDER` is independent of `AI_PROVIDER`: knowledge extraction is a
separate, opt-in capability, so `AI_PROVIDER=rule-based` together with
`EXTRACTOR_PROVIDER=openai` is a valid combination (and so is enabling the
analyzer but not the extractor). When `EXTRACTOR_PROVIDER=openai`, the extractor
reuses the same `OPENAI_*` settings above; when it is `anthropic`, it reads the
`ANTHROPIC_*` settings, validated separately from the analyzer's. See
[§5](#5-knowledge-extraction-and-admission) for details.

`EMBEDDING_PROVIDER` is a third, independent selection boundary, used by the
M12-D retrieval evaluation baseline and by the optional semantic and hybrid
search ([§9.3](#93-optional-semantic-search-flh-040)). The default `disabled` mode requires no key,
model, GPU, or embedding service and leaves `embedding_retriever_v1` unregistered;
explicitly selecting that name then returns the existing HTTP `400` unknown-
retriever response. `http` requires `EMBEDDING_MODEL` and
`EMBEDDING_BASE_URL`, calls `POST <base-url>/embeddings` with one batch, and uses
`EMBEDDING_API_KEY` only when a bearer token is needed. This OpenAI-compatible
wire adapter can point at a remote API, rented compute, or a service hosted on
another machine; it is not coupled to the analyzer/extractor OpenAI settings.
Provider timeouts return `504`, other embedding failures return `502`, and there
is no fallback to another retriever.

`LISTEN_HOST` (FLH-036) is a plain bind option: empty keeps `":" + PORT` (all
interfaces), an IP literal binds `LISTEN_HOST:PORT`, and a hostname or malformed
value stops startup. It is not access control; the Docker release does not
forward it (`.env.example` lists it, commented out).

Two groups of settings are read from the process environment only, never from
`.env`: the sign-in settings and the migration gate. `FLH_AUTH_MODE` (`off`,
the default, or `session`), `FLH_AUTH_PASSWORD_FILE`, `FLH_AUTH_TOKEN_FILE`,
`FLH_AUTH_SESSION_TTL`, `FLH_AUTH_COOKIE_SECURE` and `FLH_AUTH_TRUSTED_PROXIES`
turn on and configure single-learner sign-in
([§10.3](#103-browser-request-boundary),
[RELEASE.md](RELEASE.md#signing-in-optional)). `FLH_MIGRATE=apply` applies
pending migrations without a backup check
([§11](#11-persistence-migrations-and-recovery)).

The server reads `.env` from its working directory (the repository root for
`make run`); a missing file is fine, and a malformed one stops startup without
showing its values. A variable already present in the process environment wins
over `.env`, even when empty. Put values containing `$` or `#` in single quotes.
Invalid provider configuration (unknown provider, or `openai` or `anthropic`
without its key or model) stops startup with a clear error rather than silently falling back. The
container release never copies `.env` into the image
([RELEASE.md](RELEASE.md#configuration)).

### 10.3 Browser request boundary

The complete HTTP handler validates the request `Host` before serving either the
workbench or the API, and checks `Origin`/Fetch Metadata plus a JSON content
type for browser mutations (the sign-in page's same-origin form post is the one
urlencoded exception) before any application service runs (FLH-019, after
the FLH-013 and FLH-017 findings). It is browser-request protection, **not**
authentication: with sign-in off (the default) anyone with network access can
use the API or CLI. The
settings `HTTP_ALLOWED_HOSTS` and `HTTP_TRUSTED_ORIGINS`, their exact syntax and
the NAS guidance are documented once, in
[RELEASE.md](RELEASE.md#browser-request-boundary-and-nas-access).

**Optional sign-in** (`internal/transport/http/auth.go`) is a separate gate
behind that boundary. With `FLH_AUTH_MODE=off` the API is not wrapped and no
`/auth` route exists. With `session`, only `/healthz`, `/readyz`,
`/auth/login` and the workbench's static files (which hold no learner data)
answer anonymously; every other API request needs a session cookie
(one password, read from `FLH_AUTH_PASSWORD_FILE`; sessions live in memory) or
the command-line bearer token from `FLH_AUTH_TOKEN_FILE`, and gets `401`
otherwise. It is one learner, not accounts or roles. Setup is in
[RELEASE.md](RELEASE.md#signing-in-optional); the routes are in
[Appendix A.22](#a22-sign-in-optional).

**Invite-only instances** (`scripts/invite/`, [INVITE.md](INVITE.md)) use this
gate unchanged: each invited person gets a separate instance (its own data
directory, settings file, password and Compose project) behind a proxy the
operator sets up. The application gets no account from it, and `internal/tenancy`
is a separate experiment that no command imports. A new instance has every
provider off. Before `up`, `upgrade` and `restore` the instance script refuses the
`local` transcription provider and every service address in the instance's
settings (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `EMBEDDING_BASE_URL`,
`SPEAKING_TRANSCRIPTION_BASE_URL`, `YOUTUBE_API_BASE_URL`,
`TELEGRAM_API_BASE_URL`, `QDRANT_URL`) that is not `https` on a public address;
a host name is resolved on the host and refused when it does not resolve or any
answer is not public. No flag allows a refused value. The server itself checks
none of this, and the check does not cover what the container resolves later,
redirects, or a public address that forwards back to the operator's machines
([INVITE.md](INVITE.md) section 11). Real Docker, nginx and a tunnel have not
been run.

**Request body limits** (`internal/transport/http/body_limit.go`) sit behind
sign-in and in front of every handler. Each write route has a declared limit,
and a test fails when a new write route has none. A body above the limit answers
`413 {"error":"request body is too large"}`: unread when it declares its length,
and after reading at most the limit when it does not (chunked). The limits are
256 KiB by default, 8 KiB for `POST /auth/login`, 1 MiB for `POST /captures`
(the capture CLI's file limit), and the route's own limit plus 64 KiB for the
history import preview (8 MiB file) and speaking transcription (8 MiB audio,
base64). Handlers with a smaller limit of their own still apply it, and a body
above it answers the same `413` (4 KiB for sign-in, suggestion confirmation and
`PUT /vocabulary/{concept_id}`; 16 KiB for saved phrases, content error reports
and suggestion runs). The listener
allows 10 seconds for request headers and keeps an idle connection for 60
seconds; the read and write timeouts are configurable below.

### 10.4 Workbench

The workbench (`web/`) is an internal annotation and data-collection UI, not a
consumer product. Its views are:

<!-- doc-facts:begin workbench-views -->
13 views in tab order; the default view is `home`.

| Tab | Address | Navigation group |
| --- | --- | --- |
| Home | `#/home` | start |
| Review Today | `#/today` | start |
| Learning Records | `#/records` | knowledge |
| Knowledge Library | `#/library` | knowledge |
| Listening | `#/listening` | practice |
| Reading | `#/reading` | practice |
| Writing | `#/writing` | practice |
| Speaking | `#/speaking` | practice |
| Mistake Notebook | `#/notebook` | practice |
| Mock Exam | `#/exam` | practice |
| Concept Review | `#/review` | curation |
| Annotation Inspector | `#/inspector` | curation |
| Experiment Dashboard | `#/experiments` | curation |
<!-- doc-facts:end workbench-views -->

Listening ([§4.3](#43-listening-lessons-exam-listening-lesson-v1)), Reading
([§4.5](#45-exam-reading-v1)), Writing ([§4.6](#46-exam-writing-v1)), Speaking
([§4.7](#47-speaking-v1)), the Mistake Notebook ([§4.8](#48-mistake-notebook-v1)),
Review Today ([§4.8.1](#481-review-today-private-workbench)) and the Mock Exam
([§4.9](#49-mock-exam-v1)) have their own sections. Concept Review is
write-capable. The workbench keeps business rules and current authority in the backend: the browser
renders backend facts and never recomputes them. In development, Vite proxies
`/api` to the Go server (stripping the prefix); in production the Go server
serves the built files itself ([§10.1](#101-process-and-serving)). A unit
opened from a record can be corrected there when it belongs to the current
extraction and already has CURRENT SAME or an INVALID judgment, using only the
existing reassign, INVALID and restore endpoints (FLH-082); those endpoints do
not check extraction currency, so the workbench keeps historical units
read-only and re-reads the unit immediately before each write. Mutation
components are written to survive React StrictMode effect replay (FLH-021). Its
behaviour per view is documented in [web/README.md](../web/README.md).

The workbench and the public demo offer English (default on first use) and
Simplified Chinese interface text (FLH-083). Localization is presentation only:
a typed catalog in `web/src/i18n/` translates application text, while learner
and stored content, identities, IDs, wire values, provenance, the decision
vocabulary and raw server errors are rendered unchanged. The choice is a
browser-local preference; it never reaches the server and changes no API,
schema or stored data. The catalogs are one module per namespace and language
(`en/<ns>.ts`, `zh-CN/<ns>.ts`, gathered by `en.ts` and `zh-CN.ts`;
R6-WB-032). In the public demo the Chinese catalog is a separate chunk
requested on first need (`zhCatalog.onDemand.ts`, R6-I18N-006): English
visitors never load it; a stored Chinese choice shows a loading status until
it arrives; a failed request leaves English with a notice and is retried only
when the visitor chooses again. The workbench bundles both catalogs.

The private workbench also offers an opt-in **Endfield preview** theme
(`web/src/theme.tsx`, `web/src/theme-endfield.css`); the standard theme stays
the default. It is presentation only: one stylesheet whose every rule is
scoped to `:root[data-theme="endfield"]`, set only by the workbench's theme
selector and remembered per browser (`flh.ui-theme.v1`; unavailable storage
or another value means standard). The public demo never sets it. The style is
original CSS after the public design notes of `hhikr/endfield-ui-skill`
(revision `96702a36317b4c76538d1a20ed6beaae4e6067e2`): no game art, logo,
font or image is used. Reading surfaces stay calm (ink on paper, 1.85
leading, a 68-character measure, highlights as a highlighter stroke); cut
corners are gradient corners, never `clip-path`, so focus rings are never
clipped; `prefers-reduced-motion: reduce` turns every transition off.

**Workspace shell and entry preview (WS-WORKSPACE-UI, 2026-11-21).**
- **Shell** (`web/src/workspace.tsx`, `web/src/workspace.css`): at ≥ 1024 px a
  sticky left rail with grouped sections (`VIEW_GROUPS` in
  `web/src/workbenchViews.ts`, the unchanged tab order); below it a one-row
  section strip. Section buttons, `aria-pressed`, `#/<view>` addresses and
  history are unchanged; a skip control is the first keyboard stop.
- **Scope:** every workspace rule is scoped to `:root[data-shell="workspace"]`,
  which only the private `App` sets, and the stylesheet is imported by
  `workspace.tsx`, so the public demo build contains none of it
  (`workspace.test.tsx`; the built demo is checked by
  `web/src/demo/DemoBuild.test.ts`). Colours are tokens, dark by default and
  light under `prefers-color-scheme: light`; the Endfield theme keeps its own.
- **Records:** a record's source evidence comes first in reading order and is a
  sticky column beside the analysis and extraction at ≥ 1180 px.
- **Focus:** after a cross-view Back, focus returns to the control the link was
  followed from, else to the section title. A removed or disabled focused
  control hands focus to its nearest surviving neighbour (`useFocusRescue`);
  components that place focus themselves opt out with `data-focus-managed`.
  Escape closes the innermost open disclosure; each kept section keeps its
  scroll position.
- **Entry preview** (`web/src/portal.tsx`, `/?portal`, private server only):
  it states that FLH has no accounts; "Open the private workspace" makes one
  `GET /api/readyz` and opens `/#/home`, with distinct pending and failure
  states. It links the public demo only when the build sets
  `VITE_FLH_PUBLIC_DEMO_URL` to an https URL.

**Addresses, delivery and browser-local state (demo-refresh frontend batch).**
- **Section addresses:** each workbench section has a fragment address,
  `#/<view>` (`web/src/sectionAddress.ts`). The Knowledge Library's keyword
  search adds `?q=…&state=…`.
  - Choosing a section adds a history entry; a new search replaces it.
  - An empty fragment opens Home; an unknown one opens Home and is corrected
    in place (R6-WB-017).
  - The address names the section and the search only. An open lesson or
    task in Reading, Listening, Writing or Speaking is one more history entry
    on its section's address (`history.state`, key `flhOpen`): Back from it
    shows the list, the next Back leaves the section, and a reload opens the
    same lesson or task again. Recorded audio stays in memory; unsaved typed
    text is kept by `web/src/keptText.ts`.
  - On a phone (≤640 px) a lesson's or task's notes fold into a closed
    "About this page" (`web/src/components/AboutThisPage.tsx`), word for word;
    every control is at least 44 px high and every field at least 16 px.
- **Continue where you left off:** the learning home reads the existing
  Listening, Reading, Writing and Speaking lists, and opens the most recent
  item the learner started in each section. A starter course record (which
  exists from the import, not from the learner's start) is dated and ordered by
  its `last_activity_at` from `GET /starter-course` and labelled "Last worked
  on"; one with no action is left out. If the course cannot be read, the lists
  are used as they are, but an authored record (`origin` `authored`, an
  `authored_script` lesson) with no later action of its own shows no date
  rather than "Started" with its import time. The learner's own records are dated by their latest
  action too (`last_activity_at` on `GET /writing/tasks` and `GET
  /speaking/exercises`: the latest saved version or take; on `GET
  /reading/lessons` and `GET /listening/materials`: the latest saved mistake or
  saved word, a removed word not counted) when it is later than the start, so a
  starter day worked on earlier never hides the learner's own work saved since.
- **Recent searches:** up to 5 submitted keyword searches (`q` and the status
  filter) are kept in `localStorage` (`flh.library.recent.v1`). They are never
  sent, and each can be removed or the list cleared. No audio is ever kept in
  browser storage; unsaved typed text is, as the next item says.
- **Unsaved text kept on this device:** `web/src/keptText.ts` keeps text the
  learner typed but has not saved in `localStorage` under `flh.kept.v1:` (the
  Writing draft editor, the Speaking transcript editor, and Make practice's
  drafts, selection and practice answers, never its self-checks), so a reload,
  a lost connection or signing in again finds it, with a note that it is not
  saved yet. It is never sent: the page's explicit save is still the only
  write, and a successful save drops it, except text typed while that save
  was on its way, which stays kept for the next version. In the Writing and
  Speaking editors, when nothing is kept for the version being edited, the
  newest text kept for an earlier version (saved meanwhile on another device,
  or by a save whose answer was lost) is taken over and moved, unless it is
  already one of the saved versions. A kept text expires after 14 days.
  Make practice keeps a restored draft only while its record is at the same
  source version, and an approved stage only while the record is still marked
  for retry.
- **No connection:** a request that gets no response, or a read (`GET`) that
  has not answered after 45 seconds, is a `NetworkError`; writes have no
  timeout. The page then shows one notice in words (no connection; unsaved
  text in the three editors above is kept on this device, any other only in
  the page) with a check that asks `GET /readyz` and resends
  nothing; the next response of any status removes it. While the notice
  shows, the same check also runs by itself, once, when the browser reports
  it is online again or the tab is shown again; one check at a time, never on
  a timer. Each section keeps its
  own retry, and a write whose answer was lost is still reported as unknown,
  never resent automatically. A read the page itself aborts (closing "Last 8
  weeks" while it loads) says nothing about the connection and shows no notice.
- **Signed out:** with `FLH_AUTH_MODE=session`, a `401` shows the one sign-in
  notice ([A.22](#a22-sign-in-optional)); a section's own error says "signed
  out" in words instead of the status. Following the sign-in link remembers
  the page's address (`flh.return.v1`, 30 minutes); the sign-in page leads to
  `/`, and that load opens the remembered section once (`main.tsx`), where
  the kept text is found again.
- **One notice at a time:** the workbench shows at most one of these boxes,
  by priority: no connection, then signed out, then a newer version, then a
  section that did not load; a lower one appears once the higher ones are gone
  (`web/src/pageNotice.tsx`). It sticks to the top of the screen. When the
  session has ended and a newer version is known (an upgrade restarts FLH), the
  one box signs in again in the same tab, which leads back to the page's
  address in the new version.
- **Caching:** content-hashed `/assets/*` are served `immutable`, and
  `index.html` is `no-cache` (`NewWorkbenchHandler`).
- **First open:** the entry script carries the learning home; the larger
  sections (`deferredSection` in `web/src/App.tsx`) are files of their own,
  fetched once the page has loaded and the browser is idle, and a section whose
  file has arrived renders at once. The Mock Exam and the Experiment Dashboard
  still load on first use. A section whose file fails to load says so with one
  button: the first press asks for the file again in place; once that failed
  too, the button reloads the page (unsaved text kept by `web/src/keptText.ts`
  comes back). While there is no connection, the learner is signed out or a
  newer version is known, it shows nothing and the one page notice says what to
  do; going to another section and back asks for the file again. It asks
  `GET /auth/session` once (`web/src/LazySection.tsx`). When the connection
  comes back after none, a section whose file failed asks for it once more by
  itself; nothing else is retried by itself. All styles stay in the one entry stylesheet, and a
  workbench build leaves the public demo out (`web/vite.config.ts`,
  `WorkbenchBuild.test.ts`). Measured sizes: `docs/validation/SPEED.md`.
- **Newer version:** `web/src/freshness.tsx` compares the running entry script
  with the one `GET /` names, when the tab is shown again, a lazy chunk fails
  to load or the session ends, and offers a reload. It never reloads by itself.
  The notice says what a reload loses only where it loses something: an
  unsaved recording on Speaking, unsaved text in fields that are not kept on
  the pages that have them.

## 11. Persistence, migrations and recovery

SQLite is embedded through the pure-Go `modernc.org/sqlite` driver; no SQLite
server or CGO toolchain is needed. Migrations are embedded `.sql` files applied
at startup and recorded in `schema_migrations`. They are additive and
forward-only; there are no down migrations.

| Migration | Adds |
| --- | --- |
| `001_create_learning_entries` | `learning_entries` (including legacy nullable metadata columns; see [§3.1](#31-entry-the-learner-authored-source-record)) |
| `002_create_entry_analyses` | versioned `entry_analyses` |
| `003_create_analysis_feedback` | append-only `analysis_feedback` |
| `004_create_learning_captures` | `learning_captures` receipt table |
| `005_create_knowledge_extractions` | extractions, units, admission recommendations and overrides |
| `006_create_knowledge_concepts` | `knowledge_concepts`, `unit_concept_links`, `entry_current_extractions` |
| `007_fix_concept_resolution` | `unit_concept_memberships`, `supersedes_link_id`, `lifecycle_state`, durable-identity index |
| `008_unit_resolution_judgments` | `unit_resolution_judgments`, `unit_concept_distinctions` |
| `009_annotation_operations` | `annotation_operations` idempotency receipts |
| `010_semantic_index` | `semantic_embedding_cache` (still used); `semantic_index_collections`, `semantic_index_points` (FLH-040 bookkeeping, unused since FLH-042) |
| `011_semantic_index_runs` | `semantic_index_spaces` (lease, publication, last run), `semantic_index_physical_collections`, `semantic_index_manifest` (FLH-042) |
| `012_bilingual_explanations` | nullable explanation/statement language variants, per-language corrections and reviewed languages on feedback (FLH-095; see [§3.9](#39-bilingual-explanations-flh-095)) |
| `013_concept_suggestions` | advisory `concept_suggestion_runs`, `concept_suggestion_items`, `concept_suggestion_confirmations` (FLH-097; see [§7.6](#76-ai-assisted-concept-suggestions-flh-097)) |
| `014_listening_lessons` | `listening_materials`, `listening_transcripts`, `listening_exercises`, all append-only (Listening v1; see [§4.3](#43-listening-lessons-exam-listening-lesson-v1)) |
| `015_listening_daily` | `listening_pull_runs`, `listening_playlist_items`, `listening_preparations`, `listening_notifications`: receipts inserted before each outside call and finished once (Daily Listening; see [§4.4](#44-daily-listening-pull-prepare-notify)) |
| `016_reading_lessons` | `reading_lessons`, `reading_passages`, `reading_exercises`, `reading_preparations` (Reading v1; see [§4.5](#45-exam-reading-v1)) |
| `017_writing_tasks` | `writing_tasks`, `writing_drafts`, `writing_feedback`, `writing_feedback_requests` (Writing v1; see [§4.6](#46-exam-writing-v1)) |
| `018_speaking_exercises` | `speaking_exercises`, `speaking_takes` (audio metadata only), `speaking_transcriptions`, `speaking_transcription_requests`, `speaking_transcripts`, `speaking_feedback`, `speaking_feedback_requests` (Speaking v1; see [§4.7](#47-speaking-v1)) |
| `019_mistake_notebook` | `learning_capture_sources` (one structured source per capture, written with it), `mistake_retry_marks` (append-only) (Mistake Notebook v1; see [§4.8](#48-mistake-notebook-v1)) |
| `020_mock_exams` | `exam_sessions`, `exam_session_items` (frozen authored questions with content hashes), `exam_answers` (append-only), `exam_submissions` (at most one per session) (Mock Exam v1; see [§4.9](#49-mock-exam-v1)) |
| `021_listening_authored_scripts` | rebuilds `listening_materials` with `source_kind` (`youtube`/`authored_script`) and a unique `pack_script_id`, keeping IDs and the AUTOINCREMENT counter (authored listening scripts; see [§4.3](#43-listening-lessons-exam-listening-lesson-v1)) |
| `022_vocabulary` | `vocabulary_marks`, `vocabulary_examples`, both append-only (saved vocabulary; see [§4.8.2](#482-saved-vocabulary-private-workbench-migration-022)) |
| `025_content_error_reports` | `content_error_reports`, append-only (the learner's own reports that Reading or Listening content looks wrong; see [§4.8.3](#483-content-error-reports-private-workbench-migration-025)) |
| `026_saved_phrases` | `saved_phrases`, `saved_phrase_events`, both append-only (words and phrases saved straight from a text, not Concepts; see [§4.8.2](#482-saved-vocabulary-private-workbench-migration-022)) |

<!-- doc-facts:begin migration-count -->
`migrations/` holds 24 migrations, `001`–`026`.
<!-- doc-facts:end migration-count -->

Migration numbers are allocated by the owner in each round's plan; a lane never takes one by
writing the file first. `023` is reserved (R6-20261122) for practice storage or `review_defers`
and does not exist yet.

The optional Qdrant index is not part of the database: it holds no authority
and is recreated with `semantic-index rebuild` from the embedding cache in
SQLite, so only the SQLite database needs backing up.

Consequences that operators must respect, documented with exact procedures in
[RELEASE.md](RELEASE.md#upgrades-and-migration-rollback-limits):

- Back up before every upgrade. A newer binary migrates a new or empty database
  as soon as it starts, but a database with learner data only behind a matching
  backup marker (`<DB_PATH>.migrate-backup.json`, written by
  `cmd/flh-migrate mark-backup` or the daily wrapper after its verified backup)
  or with `FLH_MIGRATE=apply`. Otherwise it migrates nothing and stays up with
  `/readyz` 503 `migration_backup_required` (R6-WB-003,
  `docs/plans/R6-WB-MIGRATION-GATE.md`).
- An older binary does not refuse a newer database; never run one on it. It
  logs one warning on open naming the ledger migrations it does not ship,
  `flh-migrate status` lists them (`unknown`), and `flh-daily.sh up` prints a
  note on stderr (FLHX-OPS). Binaries built before this change stay silent.
- Back up only while the service is stopped, copying the database and its
  WAL/SHM sidecars; restore into a staging directory and swap it in at the same
  configured path.
- Annotation idempotency receipts live in the database: restoring an older
  backup can lose newer receipts and events.

## 12. Deliberately not built

These are intentional boundaries of the current system, not hidden features or
committed roadmap items:

- No chatbot behaviour: capture imports structured fields only and never
  contacts a model or scrapes a conversation.
- No automatic extraction, no rule-based semantic extractor, no local model,
  and no provider routing, cost optimisation or automatic provider fallback.
- No automatic retry of provider or annotation writes.
- No learned or automatically applied Concept resolver, no automatic
  BROADER/NARROWER inference, and no forced merging of ambiguous candidates.
  FLH-097 AI suggestions are advisory and are never applied without an explicit
  per-item human confirmation; there is no bulk acceptance.
- No stored or automatic review schedule, mastery estimation, CEFR or
  difficulty scoring. Review Today only shows an advisory next-review date,
  derived on read and never applied
  ([§4.8.1](#481-review-today-private-workbench)).
- No knowledge or prerequisite graph and no cross-interaction normalization.
- No training, dataset splits, SQLite FTS or reranking. The only fusion is
  the explicit, fixed-policy Knowledge Library hybrid search
  ([§9.4](#94-explicit-hybrid-search-flh-071)); the evaluation retrievers
  have none. The retrieval-evaluation baselines are request-scoped experiments. The only
  persistent vector index is the optional, disposable FLH-040 semantic search
  index ([§9.3](#93-optional-semantic-search-flh-040)), with no RAG answer
  generation and no automatic SAME decisions.
- No accounts, roles or multi-user support. Sign-in is an optional single-password
  gate, off by default ([§10.3](#103-browser-request-boundary)); the release binds
  to localhost.
- No staleness signal for extractions (the stored provenance is sufficient to
  derive one later).

The first milestone's design notes listed possible future directions
(AI-assisted classification, vocabulary and grammar extraction, review
scheduling, semantic search, listening and speaking records, Telegram
integration, adaptive database restructuring and bounded provider retries).
Some of these were later built in a narrower form, as described above; the rest
are not implemented.

## Appendix A: HTTP API reference

<!-- doc-facts:begin route-count -->
The server registers 146 routes: 55 that write and 91 that only read ([route inventory](validation/R6-ROUTES.json); some are registered only when their feature is configured).
<!-- doc-facts:end route-count -->

Conventions:

- Every route is available at the root path and, when the server runs with
  `-web-dir`, also under `/api/` with the prefix stripped.
- Errors use the shared `{"error":"..."}` shape. Messages never expose SQL,
  internal error chains, API keys, authorization headers or learning content.
- Common statuses: `400` bad id or JSON, `404` not found, `409` conflict, `413`
  request body above the route's limit ([§10.3](#103-browser-request-boundary)),
  `422` validation failure, `500` storage failure; provider failures are `502`
  (unavailable) or `504` (timeout).
- With `FLH_AUTH_MODE=off` (the default) the service is unauthenticated; with
  `session` every route except `/healthz`, `/readyz` and `/auth/login` needs a
  session or the bearer token ([A.22](#a22-sign-in-optional)) and answers `401`
  otherwise. Browser mutations must also pass the request boundary
  ([§10.3](#103-browser-request-boundary)).

### A.1 Health

```bash
curl localhost:8080/healthz
# {"status":"ok"}
curl localhost:8080/readyz
# {"status":"ready"}
```

See [§10.1](#101-process-and-serving).

### A.2 Entries

```bash
curl -X POST localhost:8080/entries \
  -H 'Content-Type: application/json' \
  -d '{"original_input":"Je suis fatigué","original_context":"texting a friend"}'
```

Response `201 Created`:

```json
{
  "id": 1,
  "original_input": "Je suis fatigué",
  "original_context": "texting a friend",
  "created_at": "2026-07-27T12:00:00Z",
  "updated_at": "2026-07-27T12:00:00Z"
}
```

`original_input` is required. Requests with an empty input or unknown JSON
fields are rejected with `400`.

An Entry response deliberately has no `category`, `explanation` or `confidence`
([§3.1](#31-entry-the-learner-authored-source-record)).

#### Get an entry

```bash
curl localhost:8080/entries/1
```

#### List entries (newest first)

```bash
curl 'localhost:8080/entries?limit=20'
# {"entries":[ ... ]}
```

### A.3 Analyses

Runs the analyzer over the entry's original data, validates the output, and
appends a new versioned analysis. The original entry is never modified.

```bash
curl -X POST localhost:8080/entries/1/analysis
```

Response `201 Created`:

```json
{
  "id": 1,
  "entry_id": 1,
  "version": 1,
  "category": "translation",
  "explanation": "Local classification selected \"translation\" because rule \"explicit_translation_request\" matched \"how do i say\" in the input.",
  "confidence": 0.85,
  "uncertainty": "AI review not advised: local evidence is explicit and unambiguous.",
  "analyzer": "rule-based:v2:fr_l2_taxonomy_v1",
  "created_at": "2026-07-27T12:00:00Z"
}
```

The `explanation` names the selected category, the strongest matching rule, and
the observable cue; the `uncertainty` states whether AI review is advised and,
if so, the specific reasons (for example: `AI review advised: only weak fallback
rules matched; original context is empty.`). Confidence is a heuristic decision
score, not a calibrated probability.

Categories, provenance strings and validation are described in
[§3.2](#32-versioned-analysis) and [§3.3](#33-analyzer-providers).

Analyzing the same entry again appends `version: 2`, and so on. A missing entry
returns `404`; metadata that fails validation returns `422`. When a model
provider (`openai` or `anthropic`) is enabled, a provider timeout returns `504`
and other provider failures return `502`; in both cases no analysis is stored
([§3.3](#33-analyzer-providers) lists the `code` values).

#### List analyses for an entry (oldest version first)

```bash
curl localhost:8080/entries/1/analyses
# {"analyses":[ ... ]}
```

### A.4 Feedback

Records immutable human judgment about an analysis. `status` is one of
`accepted`, `corrected`, or `rejected`. When `status` is `corrected`, at least
one of `corrected_category` or `corrected_explanation` is required (either or
both); for the other statuses they must be omitted. `user_note` is optional.
Adding feedback never modifies the entry or the analysis.

```bash
# Accept
curl -X POST localhost:8080/analyses/1/feedback \
  -H 'Content-Type: application/json' \
  -d '{"status":"accepted","user_note":"looks right"}'

# Correct
curl -X POST localhost:8080/analyses/1/feedback \
  -H 'Content-Type: application/json' \
  -d '{"status":"corrected","corrected_category":"grammar","corrected_explanation":"present tense of manger"}'
```

Response `201 Created`:

```json
{
  "id": 1,
  "analysis_id": 1,
  "status": "corrected",
  "corrected_category": "grammar",
  "corrected_explanation": "present tense of manger",
  "user_note": "",
  "created_at": "2026-07-28T12:00:00Z"
}
```

Since FLH-095 the body may also carry `corrected_explanation_en` and
`corrected_explanation_zh` (per-language corrections, `corrected` only, never
combined with `corrected_explanation`) and `reviewed_explanation_languages`
(a subset of `["en","zh"]`: the explanation languages shown; each must be
stored on the analysis). Per-language corrections on an analysis with no
recorded explanation language return `422`. The response echoes them; reviewed languages are
`null` when not recorded. Analyses and units carry `explanations` /
`statements` objects `{"en": …, "zh": …}` (null when not stored), and the
effective analysis adds `original_explanations` and `effective_explanations`
(per language `{"text", "basis"}`; see [§3.9](#39-bilingual-explanations-flh-095)).

A missing analysis returns `404`; input that fails validation (unknown status,
a `corrected` status with neither corrected field, a `corrected_category`
outside the `fr_l2_taxonomy_v1` taxonomy, over-length fields, or corrected
content on a non-corrected status) returns `422`. A `corrected_category` is
trimmed and lowercased before validation, so `" Grammar "` is accepted and
stored as `grammar`.

#### List feedback for an analysis (oldest first)

```bash
curl localhost:8080/analyses/1/feedback
# {"feedback":[ ... ]}
```

### A.5 Effective analysis

```bash
curl localhost:8080/analyses/1/effective
```

The resolution rules are in [§3.6](#36-effective-analysis).

Response `200 OK` for a `corrected` analysis (category corrected, explanation
retained):

```json
{
  "analysis_id": 1,
  "entry_id": 5,
  "version": 2,
  "original": { "category": "grammar", "explanation": "Original explanation" },
  "effective": { "category": "morphology", "explanation": "Original explanation" },
  "resolution": "corrected",
  "feedback_id": 19
}
```

Response `200 OK` for a `rejected` analysis (`effective` is `null`):

```json
{
  "analysis_id": 1,
  "entry_id": 5,
  "version": 2,
  "original": { "category": "grammar", "explanation": "Original explanation" },
  "effective": null,
  "resolution": "rejected",
  "feedback_id": 21
}
```

A non-numeric id returns `400`; a missing analysis returns `404`.

### A.6 Learning inventory

States and selection rules are in [§3.7](#37-learning-inventory).

#### List learning records

```bash
curl 'localhost:8080/learning-records?state=corrected&limit=50'
```

Filters (all optional): `state` (one of the five states above), `category`
(matches the **effective** category, so rejected and unanalyzed records — which
have no effective category — never match), `analyzer` (exact match on the latest
analysis's provenance, not a substring). Pagination: `limit` (default `50`, max
`200`; out-of-range values are clamped) and `before_entry_id` for descending
cursor pagination. Records are ordered by entry id descending.

**Text filter `q`** (FLH-090, optional; also accepted by `/export`):
- **What it searches:** a literal substring of the learner-authored
  `original_input` **or** `original_context`. It never searches analyses,
  corrections, feedback notes or provenance.
- **Matching:**
  - case-insensitive through Unicode lower-casing (Go `strings.ToLower`, applied
    to both sides by the read-time SQLite function `flh_search_fold_v1`);
  - no accent folding (`etat` does not match `état`);
  - no Unicode normalization (composed and decomposed accents differ).
- **Wildcards:** the test is `instr()`, not `LIKE`, so `%`, `_` and `\` are
  ordinary characters.
- **Bounds:** surrounding whitespace is trimmed, and a blank `q` means no
  filter. More than 200 characters (runes), or invalid UTF-8, is a `400`.
- **Ordering and composition:** there is no relevance ranking. It composes with
  every other filter and with `before_entry_id`.
- **Cost:** each request scans every entry's input and context; it is not an
  index lookup.

```bash
curl 'localhost:8080/learning-records?q=bien%20que&state=corrected&limit=20'
```

Response `200 OK`:

```json
{
  "records": [
    {
      "entry_id": 42,
      "original_input": "Je mange une pomme",
      "original_context": "describing lunch",
      "entry_created_at": "2026-08-01T09:00:00Z",
      "state": "corrected",
      "analysis_id": 7,
      "analysis_version": 2,
      "analyzer": "rule-based:v2:fr_l2_taxonomy_v1",
      "confidence": 0.5,
      "uncertainty": "",
      "analysis_created_at": "2026-08-01T09:05:00Z",
      "original": { "category": "grammar", "explanation": "present tense" },
      "effective": { "category": "morphology", "explanation": "present tense" },
      "feedback_id": 11
    }
  ],
  "next_before_entry_id": 42
}
```

`next_before_entry_id` is the cursor for the next page (pass it back as
`before_entry_id`); it is `null` when there are no more records. This is a
paginated view, so no total count is included — use the summary for totals. An
invalid `state`, `category`, or `before_entry_id` returns `400`.

#### Summary

```bash
curl localhost:8080/learning-records/summary
```

Aggregate counts across all entries. State counts sum to `total_entries`;
`analyzed_entries + unanalyzed_entries == total_entries`. `by_effective_category`
excludes rejected and unanalyzed records (they have no effective category);
`by_analyzer` counts the latest analysis's provenance per analyzed entry.

```json
{
  "total_entries": 6,
  "analyzed_entries": 4,
  "unanalyzed_entries": 2,
  "by_state": {
    "unanalyzed": 2,
    "unreviewed": 1,
    "accepted": 1,
    "corrected": 1,
    "rejected": 1
  },
  "by_effective_category": { "grammar": 1, "vocabulary": 1, "morphology": 1 },
  "by_analyzer": { "rule-based:v2:fr_l2_taxonomy_v1": 4 }
}
```

#### Export (JSONL)

```bash
curl localhost:8080/learning-records/export?state=accepted
```

Streams the inventory as **JSONL / NDJSON**: `Content-Type:
application/x-ndjson; charset=utf-8`, one record object per line, no enclosing
array. Each line has the same shape as a list record. It accepts the same
filters as the list endpoint, uses a larger bound (default `500`, max `5000`),
and streams line by line rather than buffering the whole export. Records are
emitted in descending entry-id order. The export never includes API keys,
environment values, or other internal data, and performs no AI call.

```
{"entry_id":42,"original_input":"Je mange une pomme","state":"accepted", ...}
{"entry_id":41,"original_input":"Bonjour","state":"unreviewed", ...}
```

The Learning Records page (workbench) uses both routes without adding any: it shows the summary's
`total_entries` and per-state counts (over every entry, whatever the filters; a failed read says
so and leaves the list alone), and a plain download link to this export for the state, category
and search currently applied (not the jump position), with `limit=5000`, the bound. The page
makes no request for the download itself.

### A.7 Capture import

Semantics, persistence and idempotency are in
[§4.1](#41-learning_capture_v1-import). This endpoint makes no AI call.

Request fields:

| Field                | Required | Notes                                                                 |
| -------------------- | -------- | --------------------------------------------------------------------- |
| `schema_version`     | yes      | Must be exactly `learning_capture_v1`; any other value returns `422`. |
| `capture_id`         | yes      | Client-generated idempotency id. Trimmed; portable charset `[A-Za-z0-9][A-Za-z0-9._:-]*` (e.g. a UUID or `manual-2026-08-04-001`). |
| `source`             | yes      | Typed vocabulary: `chatgpt-web` or `manual`. Unknown sources return `422`. Metadata only — it does **not** confer trust. |
| `original_input`     | yes      | The learner's original question. Validated like a normal entry.       |
| `original_context`   | yes      | Surrounding context. Validated like a normal entry.                   |
| `analysis`           | no       | Optional imported classification (see below).                         |
| `discussion_summary` | no       | Optional short summary of the discussion. Trimmed, bounded.           |
| `source_ref`         | no       | Mistake Notebook v1 ([§4.8](#48-mistake-notebook-v1)): `{"type", "record_id", "item", "attempt"?}` naming the exact stored exercise item, writing correction or speaking improvement. It is checked against stored data (`422` if absent) and stored in the same transaction. A second record for the same item is `409 {"code": "source_already_saved", "entry_id"}`. Without it, nothing changes |

The optional `analysis` object uses the shared `fr_l2_taxonomy_v1` taxonomy and
reuses the same validation as any other analysis: `category` (in the taxonomy),
`explanation` (required, bounded), `confidence` (in `[0, 1]`), and optional
`uncertainty` (bounded). If the analysis is present but invalid, the **whole
capture fails and nothing is stored**.

#### Import with an analysis

```bash
curl -X POST localhost:8080/captures \
  -H 'Content-Type: application/json' \
  -d '{
    "schema_version": "learning_capture_v1",
    "capture_id": "b1f0c3a2-1e8c-4b0a-9f0e-2a7d6c5b4a30",
    "source": "chatgpt-web",
    "original_input": "Je parle japonais ou je parle le japonais ?",
    "original_context": "Whether language names take an article after parler.",
    "analysis": {
      "category": "grammar",
      "explanation": "After parler a language name is normally used without an article.",
      "confidence": 0.9,
      "uncertainty": "Usage may vary when the language is the object."
    },
    "discussion_summary": "Compared parler japonais with apprendre le japonais."
  }'
```

Response `201 Created`:

```json
{
  "capture_id": "b1f0c3a2-1e8c-4b0a-9f0e-2a7d6c5b4a30",
  "entry_id": 42,
  "analysis_id": 7,
  "created": true
}
```

The server creates the entry, a **version-1** analysis with server-constructed
provenance `imported:chatgpt-web:learning_capture_v1`, and a capture receipt —
all atomically. The entry is then readable at `GET /entries/42`, the analysis at
`GET /entries/42/analyses`, and the record appears in the learning inventory.

#### Import without an analysis

```bash
curl -X POST localhost:8080/captures \
  -H 'Content-Type: application/json' \
  -d '{
    "schema_version": "learning_capture_v1",
    "capture_id": "manual-2026-08-04-001",
    "source": "manual",
    "original_input": "Comment dit-on \"apple\" ?",
    "original_context": "vocabulary lookup",
    "discussion_summary": "Asked for the French word for apple."
  }'
```

Response `201 Created` (note the explicit `null` analysis id):

```json
{
  "capture_id": "manual-2026-08-04-001",
  "entry_id": 43,
  "analysis_id": null,
  "created": true
}
```

The entry is created with no analysis, so it appears in the inventory as
`unanalyzed`. It can still be analyzed later through the ordinary
`POST /entries/{id}/analysis` endpoint, which appends version 1 as usual.

#### Idempotency summary

New `capture_id` → `201` with `created: true`; same id and same normalized
content → `200` with `created: false` and no new rows; same id with different
content → `409`, existing capture untouched.

#### Look up a capture

`GET /captures/{capture_id}`:

```bash
curl localhost:8080/captures/manual-2026-08-04-001
```

Response `200 OK`:

```json
{
  "capture_id": "manual-2026-08-04-001",
  "schema_version": "learning_capture_v1",
  "source": "manual",
  "entry_id": 43,
  "analysis_id": null,
  "discussion_summary": "Asked for the French word for apple.",
  "created_at": "2026-08-04T09:00:00Z"
}
```

The lookup returns metadata and references only. It never returns the content
fingerprint and never duplicates the full entry or analysis content — fetch those
through the existing entry, analysis, and inventory endpoints. A malformed
`capture_id` returns `400`; an unknown one returns `404`.

#### Status codes and error format

| Situation                                   | Status |
| ------------------------------------------- | ------ |
| New capture created                         | `201`  |
| Exact idempotent replay                     | `200`  |
| Invalid JSON / unknown field / trailing JSON | `400` |
| Unsupported `schema_version`                | `422`  |
| Invalid content (source, entry data, analysis) | `422` |
| Same `capture_id` with changed content      | `409`  |
| `source_ref` names an item already saved under another `capture_id` | `409` `{"code": "source_already_saved", "entry_id"}` |
| `source_ref` does not name a stored, completed item | `422` |
| Lookup of a missing capture                 | `404`  |
| Malformed `capture_id` on lookup            | `400`  |
| Unexpected storage failure                  | `500`  |

Errors use the shared `{"error":"..."}` shape. Messages are concise and never
expose SQL, the content fingerprint, API keys, environment variables, internal
error chains, or authorization headers.

#### Security notes

`source` is descriptive metadata, not an authorization signal: a `chatgpt-web`
capture is not trusted more than a `manual` one, and the analyzer provenance is
always constructed on the server. Like the rest of this service, the endpoint is
unauthenticated unless sign-in is on ([A.22](#a22-sign-in-optional)) — do not
expose it directly to untrusted networks without sign-in or other authentication
in front of it. It performs no outbound request and reads no
secret material.

### A.8 Knowledge extraction and admission

Semantics are in [§5](#5-knowledge-extraction-and-admission). Extraction is
disabled by default and returns `503` until an extractor is configured:

```bash
# Enable knowledge extraction (independent of AI_PROVIDER):
export EXTRACTOR_PROVIDER=anthropic            # or openai with OPENAI_*
export ANTHROPIC_API_KEY=replace-with-your-key
export ANTHROPIC_MODEL=replace-with-your-model  # see docs/DAILY_USE.md for the recommendation
go run ./cmd/server
```

#### Run an extraction

```bash
curl -sS -X POST http://localhost:8080/entries/1/extractions
# 201 -> {"id":10,"entry_id":1,"version":1,"source_analysis_id":3,
#         "source_feedback_id":null,"extractor":"anthropic:...:knowledge_extraction_v2",
#         "created_at":"...","units":[{"id":100,"ordinal":1,"kind":"grammar",
#         "canonical":"vouloir + infinitif","statement":"...","example":null,
#         "confidence":0.9,"admission":{"ruleset":"knowledge_admission_v1",
#         "machine_state":"active","machine_reason":"default_active",
#         "effective_state":"active","latest_override":null}}]}
```

#### List an entry's extractions (newest version first)

```bash
curl -sS http://localhost:8080/entries/1/extractions
# {"extractions":[ ... ]}
```

#### Get one extraction

```bash
curl -sS http://localhost:8080/extractions/10
```

#### Admission: override, read state, and history

```bash
# Suppress a unit the learner has already mastered (append-only).
curl -sS -X POST http://localhost:8080/knowledge-units/100/admission-overrides \
  -H 'Content-Type: application/json' \
  -d '{"decision":"suppressed","reason":"mastered","note":"already know this"}'

# Effective admission state (machine recommendation + latest override).
curl -sS http://localhost:8080/knowledge-units/100/admission

# Full append-only override history (oldest first).
curl -sS http://localhost:8080/knowledge-units/100/admission-overrides
```

The `GET` endpoints never call the extractor. Only `POST
/entries/{id}/extractions` invokes AI.

| Situation                                       | Status |
| ----------------------------------------------- | ------ |
| Extraction created                              | `201`  |
| Override created / admission read               | `201` / `200` |
| Invalid path id / invalid JSON                  | `400`  |
| Entry / extraction / knowledge unit not found   | `404`  |
| Entry not eligible (unanalyzed / rejected)      | `409`  |
| Source changed while the provider ran           | `409`  |
| Invalid extractor output / invalid override     | `422`  |
| Extractor disabled                              | `503`  |
| Provider timeout                                | `504`  |
| Provider unavailable / invalid provider output  | `502`  |

| Unexpected storage failure                      | `500`  |

Provider failures carry a `code` (`provider_auth_failed`, `provider_rate_limited`,
`provider_model_unavailable`, …) as listed in [§3.3](#33-analyzer-providers).

On any failure nothing partial is persisted, and a result whose source
interpretation changed while the provider ran is discarded with `409`
([§5](#5-knowledge-extraction-and-admission)).

### A.9 Capture CLI

The CLI's design is in [§4.2](#42-capture-cli).

`cmd/capture` is a thin command-line client for `POST /captures`. It reads a
prepared `learning_capture_v1` JSON document from a file or stdin and posts it,
**unchanged**, to a running backend. It is only a transport client:

```
capture CLI  ≠ chatbot
             ≠ analyzer
             ≠ importer that rewrites data
```

It contacts no AI model, does not scrape ChatGPT, and never rewrites, normalizes,
reclassifies, or fingerprints your payload. The server remains the single source
of truth for every capture rule (schema, source, entry, taxonomy, and analysis
validation, fingerprinting, idempotency, and conflict detection). The CLI only
performs transport-level sanity checks (non-empty payload, valid URL, decodable
response).

#### Usage

Start the server in one terminal:

```bash
make run
```

Then submit a capture in another terminal — by file:

```bash
go run ./cmd/capture -file examples/captures/manual-example.json
```

or from stdin (both forms work):

```bash
cat examples/captures/manual-example.json | go run ./cmd/capture
go run ./cmd/capture < examples/captures/manual-example.json
```

On success it prints a stable summary:

```
capture stored (new)
capture_id:  manual-example-001
entry_id:    1
analysis_id: null
created:     true
```

Verify the capture landed by listing the learning inventory:

```bash
curl 'localhost:8080/learning-records?limit=20'
```

The new entry appears as an `unanalyzed` record (or `unreviewed` when the capture
included an analysis). A capture with an analysis instead prints its
`analysis_id` and shows the imported analysis in the inventory.

#### Backend URL

The backend base URL is resolved with this precedence:

```
-url flag  ->  FRENCH_HUB_URL  ->  http://localhost:8080
```

```bash
# Explicit flag (highest precedence)
go run ./cmd/capture -url http://localhost:8080 -file examples/captures/manual-example.json

# Environment variable
export FRENCH_HUB_URL=http://localhost:8080
go run ./cmd/capture -file examples/captures/manual-example.json
```

A server with `FLH_AUTH_MODE=session` additionally needs
`FRENCH_HUB_TOKEN_FILE` ([§4.2](#42-capture-cli)).

#### Batch import and preview

Several prepared files can be sent in one run. Preview first; it reads the files
and makes no HTTP request:

```bash
go run ./cmd/capture -batch -preview captures/*.json
go run ./cmd/capture -url http://localhost:8080 -batch captures/*.json
```

Flags come before the files. Files are processed in byte-wise path order, one
request each, at most 100 per run. Each line reports the outcome (`created`,
`replayed`, `conflict`, `invalid`, `unconfirmed`, `not_attempted`), the path,
the `capture_id`, whether the client (`local`) or the server decided, and the
HTTP status; a final `summary:` line counts each outcome. Exit status: `0` all
created/replayed, `1` some conflict or invalid, `3` some unconfirmed or not
attempted, `2` refused before anything was sent. After `3`, rerun the same
command with the same, unchanged files: stored captures come back as `replayed`
and nothing is duplicated. The design is in [§4.2](#42-capture-cli).

#### Exit status and error handling

The CLI exits `0` on success, including an **idempotent replay**: resubmitting
the same capture prints `capture already existed (idempotent replay)` with
`created: false` and still exits `0`. It exits non-zero and prints a concise
message to stderr for a conflict (`409`, same `capture_id` with different
content — the existing capture is left untouched), a validation error
(`400`/`422`, showing the server's safe public message), or an unexpected server
error (`500`). Errors carry only the status code and the server's own message —
never your learning content, credentials, or authorization headers. The client
uses a bounded request timeout, performs no retries, and makes no AI call.

### A.10 Concepts, membership and extraction selection

Handlers contain no SQL; all decisions run through the application
`ConceptService`, following the existing error conventions (`400` bad id/JSON,
`404` not found, `409` conflict, `422` validation, `500` storage):

- `GET  /concepts` (optional `?state=`) — list concepts.
- `POST /concepts` — create a concept from an explicit identity (optionally
  seeding + linking a unit as SAME **atomically**, in one repository transaction:
  if the seed link fails, no concept persists either). The seed SAME only
  **establishes** membership for an **unresolved** unit; if the seed unit already
  has a current SAME membership the whole transaction rolls back with `409`
  (`ErrConceptConflict`) — nothing is created, no event is appended, the existing
  membership is untouched. Moving an existing membership is `ReassignSame`'s job
  alone.
- `GET  /concepts/{id}` — a concept with its links.
- `POST /concepts/{id}/preferred-unit` — explicitly select the preferred unit.
- `GET  /knowledge-units/{id}/concept-resolution` — read-only: what the
  deterministic resolver would decide for this unit (records nothing).
- `POST /knowledge-units/{id}/concept-links/same` — accept a SAME membership for
  a unit that has **no** current SAME (conflicts if it already has one).
- `GET  /knowledge-units/{id}/concept-membership` — read-only current-membership
  read model. Returns the unit's **current** SAME membership straight from the
  `unit_concept_memberships` projection (`{"unit_id":…,"current_membership":
  {"concept_id":…,"link_id":…,"updated_at":…}}`), or an explicit
  `"current_membership": null` when the unit is unresolved. It never scans the
  append-only event log, so a superseded-but-still-`accepted` event cannot be
  mistaken for the current answer. `404` if the unit does not exist.
- `PUT  /knowledge-units/{id}/concept-membership` — human correction that *moves*
  a unit's current SAME membership to a different concept even when one already
  exists (milestone 10.5.1). Returns `409` only for a genuinely invalid move,
  never merely because a prior SAME decision exists. This is the **only**
  operation permitted to move an existing current membership; concept creation
  with a seed SAME establishes membership only for an unresolved unit and never
  reassigns.
- `POST /knowledge-units/{id}/concept-membership/reject` — explicit human
  membership-level clear (milestone 10.6): the unit does not belong to its
  current Concept. It is not the unit-level INVALID judgment
  ([§7.2](#72-annotation-labels-invalid-and-distinct), A.11). Clears the unit's current SAME membership and records the rejection as an
  immutable append-only event (`relation='same'`, `status='rejected'`) that
  supersedes the in-force SAME — negative evidence, not a deleted row. Also clears
  a now-invalid `preferred_unit_id`. Idempotent: rejecting a unit with no current
  SAME is a `200` no-op with a null `link`. `404` if the unit does not exist. The
  concept's derived support drops on the next read.
- `POST /knowledge-units/{id}/concept-links/relation` — record
  broader/narrower/related.
- `GET  /reviewable-units` (optional `?entry_id=`) — units of a current
  extraction with no CURRENT SAME membership that are not currently INVALID, with their derived candidate identity for a reviewer. Each entry also
  carries the unit's `example` and extraction `confidence` (milestone 10.6) so the
  review UI needs no extra round-trip. Without the paging parameters below, the
  response is the original complete list `{"reviewable_units":[...]}`, unchanged
  (entry order is now explicit `entry_id ASC`, then ordinal).

  **Paged contract** (FLH-090; opt-in by any of `limit`, `after`, `from_unit_id`):
  - **Eligibility:** the same as the complete list, including `entry_id` scoping.
  - **Order:** one strict total order, `entry_id ASC, ordinal ASC, unit_id ASC`.
  - **`limit`:** default `50`, max `200`; clamped.
  - **`after=<cursor>`:** continues strictly after an opaque cursor taken from
    `next_cursor`.
  - **`from_unit_id=<id>`:** starts at that unit's own position (inclusive). It
    works even if the unit is no longer reviewable or no longer current, so a
    reviewer can resume without loading earlier pages; it is one bounded lookup.
    `after` and `from_unit_id` are exclusive.
  - **Response:** `{"reviewable_units":[...], "next_cursor": "..."|null,
    "limit": 50}`. Paged items add `entry_id`, and `next_cursor` is `null` when
    no unit followed at read time.
  - **Errors:** `400` for an invalid limit, cursor or locator, for both
    parameters together, and for a locator outside the scoped entry. `404` for
    an unknown entry or unit.
  - **Consistency:** pages are separate reads, not a snapshot. A unit decided
    between requests is simply absent from later pages. A unit whose key sorts
    before the cursor, for example a new extraction of an earlier entry, appears
    only on a later restart. No unit is returned twice within one cursor chain.
- `GET  /entries/{id}/current-extraction` — inspect selected extraction and mode.
- `PUT  /entries/{id}/current-extraction` — explicit persistent pin (including a
  pin to the latest version); request `{"extraction_id":34}`.
- `DELETE /entries/{id}/current-extraction` — remove the pin and resume automatic
  latest-successful selection. Bodyless, idempotent for an existing entry.

All three return `200` with `{"entry_id":12,"current_extraction_id":34,
"selection_mode":"pinned"}`. The existing ID fields are unchanged; the additive
`selection_mode` is exactly `automatic` or `pinned`. Pinning latest still reports
`pinned`. In automatic mode without a successful extraction, the ID is null.
GET is read-only. DELETE clears only the `entry_current_extractions` projection
row in a transaction and returns the resulting automatic snapshot. Unknown
entry is `404`; invalid/nonpositive path ID is `400`; storage failure is `500`.
PUT retains `400` for invalid JSON and `422` for an invalid or cross-entry target,
without changing the old pin. The browser boundary covers this DELETE on root
and workbench `/api/` routes before services execute.

No migration or annotation rewrite: extraction/unit/history, SAME memberships,
INVALID and DISTINCT records remain intact. Derived current-unit projections,
reviewability and support follow the selected extraction immediately. See
[FLH-023 frontend handoff](plans/FLH-023-extraction-selection-mode.md).

### A.11 Annotation labels, effective annotation and operations

- `POST /knowledge-units/{id}/invalid`, `POST /knowledge-units/{id}/invalid/restore`,
  `GET /knowledge-units/{id}/invalid` — unit-level INVALID judgment
  ([§7.2](#72-annotation-labels-invalid-and-distinct)).
- `POST /knowledge-units/{id}/concept-distinctions`,
  `GET /knowledge-units/{id}/concept-distinctions` — explicit DISTINCT pairs.
- `GET /knowledge-units/{id}/effective-annotation`, `GET /effective-annotations` —
  effective annotation read models ([§7.3](#73-effective-annotation),
  [§7.4](#74-effective-annotation-inspector)).
- `GET /annotation-operations/{uuid}` — committed idempotency receipt
  ([§7.5](#75-annotation-request-idempotency)). DISTINCT and
  BROADER/NARROWER/RELATED POSTs accept an optional `Idempotency-Key` UUID.

### A.12 Dataset, quality and retrieval reports

All are read-only GETs ([§8](#8-annotation-dataset-and-retrieval-research)):

```bash
curl -sS http://localhost:8080/annotation-dataset/v1          # JSON envelope
curl -sS http://localhost:8080/annotation-dataset/v1/export   # NDJSON
curl -sS http://localhost:8080/annotation-dataset/v1/quality
curl -sS http://localhost:8080/retrieval-evaluation/v1        # default: exact signature
curl -sS 'http://localhost:8080/retrieval-evaluation/v1?retriever=weighted_lexical_retriever_v1'
curl -sS 'http://localhost:8080/retrieval-evaluation/v1?retriever=bm25_retriever_v1'
curl -sS 'http://localhost:8080/retrieval-evaluation/v1?retriever=embedding_retriever_v1'  # only when EMBEDDING_PROVIDER=http
curl -sS http://localhost:8080/retrieval-comparison/v1
```

An unknown retriever returns `400` with `{"error":"unknown retriever"}`. An
invalid dataset returns `200` with `state: "blocked_invalid_dataset"` and null
metrics; `500` is reserved for a report build failure or, for the comparison, a
population mismatch.

### A.13 Knowledge Library

| Endpoint (GET, also under `/api`) | Returns |
| --- | --- |
| `/knowledge-library/concepts?q=&state=&limit=` | Search or browse; `knowledge_library_search_v1` |
| `/knowledge-library/concepts/{id}` | Identity, status, preferred unit, supporting units, non-supporting current members, current relations, historical units |
| `/knowledge-library/units/{id}/source` | Original entry, extraction, current-extraction selection, and the interpretation (analysis + feedback then) the extraction used |

Search parameters and limits are in [§9.1](#91-search-contract-and-limitations).
Invalid `q`, `state` or `limit` returns `400`; unknown ids return `404`; these
routes accept GET only.

`GET /knowledge-library/semantic-search?q=&state=&limit=` (FLH-040) returns
schema `knowledge_library_semantic_search_v2` (FLH-042): the query, its
representation, the space and the physical collection queried, the recorded
publication and last-run history (`published_at`, `last_run_outcome`,
`last_error`, `health_verified: false`), counts of considered,
skipped (`missing`, `stale`, `incompatible`, `non_positive`) and state-filtered
hits, and results with `concept`, `similarity`, `current_member_count` and
`supporting_unit_count`. `q` is required. Status codes are listed in
[§9.3](#93-optional-semantic-search-flh-040).

`GET /knowledge-library/hybrid-search?q=&state=&limit=&depth=` (FLH-071)
returns schema `knowledge_library_hybrid_search_v1`:
- `query`, `state`, `limit` and `depth`;
- `policy`: `version`, `rrf_k`, `weights`, `tie_break`;
- `score_note`;
- `components.keyword`: `returned`, `total_matches`, `truncated_at_depth`,
  `matching`;
- `components.semantic`: `returned`, `considered`, `skipped`,
  `filtered_by_state`, `query_representation`, `index`;
- `total_candidates`, `truncated`;
- `dropped_after_fusion`: `missing`, `filtered_by_state`,
  `changed_during_search`, `duplicate_component_ids`;
- `results`, each with `concept`, `fused_score`, `sources`, `keyword` (`rank`,
  `match_tier`, `matched_fields`, or null), `semantic` (`rank`, `similarity`,
  or null) and the two counts.

`q` is required. Invalid parameters return `400`; without semantic search the
route returns `503`, and other failures use the semantic status codes
([§9.4](#94-explicit-hybrid-search-flh-071)).

### A.14 Concept suggestions (FLH-097)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /concept-suggestion-runs?limit=` | `enabled`, `generator` (null when disabled), `candidate_policy`, `limits`, recent `runs` (newest first, default 20, max 50, no items) |
| `POST /concept-suggestion-runs` | Body `{"unit_ids":[…]}`, header `Idempotency-Key` (UUID, required). `201` run with items (replay adds `Idempotency-Replayed: true`); `400` missing/invalid key or JSON; `409` key used for other `unit_ids` or in progress; `422` invalid, oversized or not-reviewable input; `502`/`504` `{error, run}` with the stored failed run; `503` disabled |
| `GET /concept-suggestion-runs/{id}` | Run with items and derived state; `404` unknown |
| `GET /concept-suggestion-runs/operations/{key}` | Run committed under the key; `404` means nothing committed, never canceled |
| `POST /concept-suggestion-items/{id}/confirm` | Body `{"concept_id": n}`. `201` `{item, link, replayed}` (replay adds `Idempotency-Replayed: true`); `404` unknown item; `409` `{error, stale_reasons}` or membership conflict; `422` no suggestion or a different Concept |

A run has `id`, `operation_id`, `status` (`completed`/`failed`),
`failure_code` (`provider_timeout`, `provider_unavailable`, `invalid_output` or
null), `generator`, `candidate_policy`, `candidate_limit`, `provider_called`,
`unit_ids`, `item_count`, `suggested_count`, `created_at` and `items`. An item
has `id`, `run_id`, `ordinal`, `unit_id`, `entry_id`, `source_extraction_id`,
`outcome` (`suggested`, `no_suitable_candidate`, `uncertain`,
`no_candidates`), `suggested_concept_id`, `reason`, `candidates` (`concept_id`,
`rank`, `source`, `signature`, `target`), `state`, `stale_reasons`,
`current_concept_id`, `confirmation` (`id`, `link_id`, `created_at`,
`still_current`, or null),
`unit` (the reviewable-unit shape) and `created_at`. The public demo boundary
does not expose these routes.

### A.15 Listening lessons (Listening v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /listening/materials` | `materials` (newest first: `material`, `transcript_version` or null, `segment_count`, `latest_exercise` without `content`, or null, `last_activity_at` — the latest saved mistake or saved word, `null` before the first) and `generation` (`enabled`, `generator` or null). No provider call |
| `POST /listening/materials` | Body `{"source_url", "title", "transcript"?}` (unknown fields refused, 32 KiB). `201` lesson; `400` invalid JSON; `413` too large; `422` invalid link, title or transcript (messages name the field or line, never the text) |
| `GET /listening/materials/{id}` | Lesson: `material`, `transcript` (`id`, `version`, `has_timestamps`, `segments` [`index`, `start_seconds` or null, `text`]) or null, `exercises` (newest first, with `content`), `current_exercise_id` (the exercise to show, or null; for an authored script the authored exercise of its current revision), `script_revision` (authored script: `script_id`, `revision`, `fingerprint`, `pack_status` [`up_to_date`, `update_available`, `title_changed`, `not_in_pack`], `pack_fingerprint` or null; null for YouTube), `generation`. `404` unknown. No provider call |
| `POST /listening/materials/{id}/transcripts` | Body `{"transcript"}`. `201` lesson with the next transcript version; `404`; `409` `{code: "authored_script"}` for an authored script (nothing stored); `422` |
| `POST /listening/materials/{id}/exercises` | Optional UUID `Idempotency-Key`; optional body `{"confirm_unknown_retry": true}`. One provider call through the shared preparation path. `201` `{preparation, exercise}`; `200` same-key replay (`Idempotency-Replayed: true`) in any state, no call; `502`/`504` `{error, preparation, exercise}` with the stored attempt and failed exercise (`preparation.state` is `failed` or `unknown`); `409` `{code}`: `authored_script` (an authored script keeps its authored exercise; checked first, no attempt, no call, nothing stored), `no_transcript` (no call), `preparation_in_progress` or `outcome_unknown` (no call; the blocking `preparation` is returned), `key_conflict`; `503` disabled (nothing stored); `404`; `400` invalid key or body |
| `GET /listening/preparations/{key}` | `{preparation, exercise}` for an attempt (`exercise` without `content`, null while unfinished). `404` nothing recorded under the key (never proof it was not sent) |
| `GET /listening/scripts` | `pack` (`flh_listening_script_pack_v1`) and `scripts`: `id`, `title`, `genre`, `style_level`, `source_pack`, `notice`, `lines`, `questions`, `imported_material_id`, `imported_revision` and `pack_status` (null when not imported). No line, choice or key. No provider call |
| `POST /listening/scripts/{id}` | No body. Imports the authored script with its exercise (revision 1) in one transaction, no provider call. `201` lesson; `200` already imported and its current revision has the pack's content and title (`Idempotency-Replayed: true`, nothing written); `404` unknown script; `409` `{code: "script_conflict", material_id, current_revision, pack_status}` (nothing written; an update is the explicit route below) |
| `GET /listening/materials/{id}/script-update` | Read-only preview: `material_id`, `script_id`, `current_revision`, `current_fingerprint`, `pack_status`, `pack_fingerprint`, `next_revision` (null unless `update_available`), `changes` (`lines` [`line`, `change` `changed`/`added`/`removed`, `before_line`, `after_line`, `before`, `after` {`id`, `speaker`, `text`} or null; lines aligned by content], `lines_renumbered` [`before`, `after`]: unchanged lines that only get a new number, `questions` [`item_id`, `change`, `before_position`, `after_position`, `fields` among `kind`, `question`, `choices`, `expected_answer`, `accepted_alternatives`, `wrong_answers`, `rationale`, `segments`, `evidence`, `position`; `before`, `after` items or null], `annotations_changed`). `404`; `409` `{code}` `not_authored_script` or `script_not_in_pack` |
| `POST /listening/materials/{id}/script-update` | Body `{"from_revision", "pack_fingerprint"}` from the preview (unknown fields refused). Appends the next revision in one transaction, no provider call. `201` `{revision, replayed: false, lesson}`; `200` the current revision already has the pack's content (`Idempotency-Replayed: true`, nothing written); `409` `{code: "stale_preview", preview}` (pack or lesson changed since the preview; nothing written), `not_authored_script`, `script_not_in_pack`, `script_title_changed`; `422` `from_revision` < 1 or a malformed fingerprint; `400`; `404` |
| `GET /listening/materials/{id}/revisions/{n}` | One revision of an authored script: `material_id`, `revision`, `current_revision`, `fingerprint`, `transcript`, `exercise` (with `content`). `400` invalid revision; `404` unknown lesson or revision; `409 not_authored_script`. No provider call |
| `GET /listening/materials/{id}/revisions` | Revision studio: `material_id`, `title`, `script_id`, `current_revision`, `pack_status`, `pack_fingerprint`, `revisions` [`revision`, `current`, `created_at`, `fingerprint`, `transcript_id`, `lines`, `exercise_id`, `generator`, `questions`, `audio` (`none`), `linked_records` [`entry_id`, `item`, `in_review_today`] or null without a notebook]. `404`; `409 not_authored_script`. Read-only |
| `GET /listening/materials/{id}/revision-compare?from=A&to=B` | `material_id`, `current_revision`, `from`/`to` {`revision`, `fingerprint`, `exercise_id`, `created_at`}, `blocks` [`kind` `same`/`renumbered`/`changed`/`added`/`removed`, `before_line`, `after_line`, `before`, `after`, `speaker_changed`, `words` [`op` `same`/`inserted`/`removed`, `text`]], `changes` (as the update preview). `400` bad revision; `404`; `409 not_authored_script`. Read-only |
| `GET /listening/materials/{id}/restore?revision=N` | Restore preview: the comparison (from = current, to = N), `target_revision`, `target_fingerprint`, `next_revision` (null when blocked), `blocked` (`is_current`, `same_content` or null), `current_exercise_id`, `records_on_current`. Read-only |
| `POST /listening/materials/{id}/restore` | Body `{"from_revision", "revision", "fingerprint"}` from the preview. Appends N's lines and authored exercise as the next revision. `201` `{revision, restored_from, replayed: false, lesson}`; `200` the current revision already has N's content (`Idempotency-Replayed: true`); `409` `{code: "stale_preview", preview}` or `not_authored_script`; `422` malformed, or N is current; `404` |

A `material` has `id`, `source_kind` (`youtube` or `authored_script`),
`video_id` and `source_url` (null for an authored script), `pack_script_id`
(null for YouTube), `title` and `created_at`. A transcript segment of an
authored script also has `speaker`; its `start_seconds` is always null.

An exercise has `id`, `transcript_id`, `status` (`completed`/`failed`),
`failure_code` (`provider_timeout`, `provider_unavailable`, `invalid_output`
or null), `generator`, `created_at` and `content` (`items`: `kind`, `question`,
`expected_answer`, `rationale_en`, `rationale_zh`, `segments`, and for an
authored script `id`, `evidence` [`segment`, `excerpt`], and `choices` with
`wrong_answers` [`answer`, `why_wrong_en`, `why_wrong_zh`] or
`accepted_alternatives`; `annotations`: `kind`, `segment`, `excerpt`,
`note_en`, `note_zh`; null when failed). The public demo boundary does not
expose these routes.

Lesson reads also carry `state` (`waiting_for_transcript`, `ready_to_prepare`,
`in_progress`, `prepared`, `failed`, `outcome_unknown`), `in_playlist`,
`preparations` and `notifications` (newest first) and `notification`
(`enabled`, `channel`); list rows carry `state` and `in_playlist`. A
`preparation` has `id`, `operation_id`, `material_id`, `transcript_id`,
`trigger` (`explicit`/`pull`), `pull_run_id`, `after_unknown`, `started_at`,
`deadline_at`, `finished_at`, `state` (`in_progress`, `completed`, `failed`,
`unknown`) and `exercise_id`.

### A.16 Daily Listening

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /listening/daily` | `pull_enabled`; `source` (`enabled`, `name`); `preparation` (`enabled`, `generator`, `daily_cap`, `timezone`, `today`, `used_today`); `notification` (`enabled`, `channel`); `last_run` or null. No outside call |
| `POST /listening/pull` | Required UUID `Idempotency-Key`, no body. Runs one pull (trigger `manual`). `201` the finished run; `200` same-key replay (`Idempotency-Replayed: true`), running or finished; `409` `{code: "busy", run}` while another run holds its lease (nothing started); `503` not configured; `400`; `500` (check the run by its key) |
| `GET /listening/pull-runs/{key}` | The run. `404` nothing recorded under the key |
| `POST /listening/exercises/{id}/notifications` | Required UUID `Idempotency-Key`; optional body `{"confirm_unknown_retry": true}`. Explicitly sends again when the exercise's latest notification `failed` or is `unknown` (the latter needs the confirmation). `201` the recorded attempt with its `state`; `200` same-key replay; `409` `{code}`: `outcome_unknown`, `in_progress`, `not_retryable` (none yet, or already sent), `not_completed`, `key_conflict`; `503` notifications off; `404` |
| `GET /listening/notifications/{key}` | The send attempt. `404` nothing recorded under the key |

A run has `id`, `operation_id`, `trigger` (`manual`/`scheduled`), `status`
(`running`, `finished`, `interrupted`; a running run past its lease reads as
interrupted), `started_at`, `lease_expires_at`, `finished_at`, `source`
(`outcome`, `failure`), `items` (`seen`, `created`, `known`, `skipped`),
`preparation` (`outcome`, `attempt`) and `notification` (`outcome`, `attempt`).
A notification has `id`, `operation_id`, `exercise_id`, `channel`, `trigger`,
`pull_run_id`, `after_unknown`, `started_at`, `deadline_at`, `finished_at`,
`state` (`in_progress`, `sent`, `failed`, `unknown`) and `failure_code`
(`not_sent`, `refused`, `no_response` or null). The public demo boundary does
not expose these routes.

### A.17 Reading (Reading v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /reading/lessons` | `lessons` (newest first: `lesson`, `passage_version`, `paragraphs`, `state`, `last_activity_at` — the latest saved mistake or saved word, `null` before the first) and `generation`; `state` is the one the lesson view shows, read for all lessons in a fixed number of queries (no exercise content is read). No provider call |
| `POST /reading/lessons` | Body `{"title", "text", "source_url"?}` (unknown fields refused, 32 KiB). `201` lesson; `422` invalid title, text or link (https only, never fetched) |
| `GET /reading/lessons/{id}` | `lesson`, `passage` (latest: `id`, `version`, `segments` [`id`, `text`]), `versions`, `exercises` (newest first, with `content`), `preparations`, `state` (`ready_to_prepare`, `in_progress`, `prepared`, `failed`, `outcome_unknown`), `generation`. No provider call |
| `GET /reading/lessons/{id}/asked-marks` | `reading_asked_marks_v1`, derived on each read and never stored, for the latest passage: `lesson_id`, `passage_id`, `passage_version`, `terms_used`, `terms_total`, `marks` (`segment`, `start`, `end` as UTF-16 offsets, `text`, `concept_ids`) and `concepts` (marked ones only: `concept_id`, `target`, `pedagogical_intent`, `scope`, `question_count`, `questions` [`entry_id`, `unit_id`, `unit_canonical`, `original_input`, `original_context`, `created_at`], at most 5). `Cache-Control: no-store`. No provider call, no exercise read. `400` bad id; `404`; `503` Reading or the Knowledge Library not wired (§4.5) |
| `POST /reading/lessons/{id}/passages` | Body `{"text"}`: the next passage version (`201`); `422` for an authored example |
| `GET /reading/examples` | `pack`, `notice`, `examples` (`id`, `title`, `format`, `style_level`, `paragraphs`, `questions`, `has_inference`, `imported_lesson_id`) |
| `POST /reading/examples/{passage_id}` | Imports the authored passage and its reviewed exercise (no provider call). `201` new; `200` already imported (`Idempotency-Replayed: true`); `404`; `409 pack_conflict` |
| `POST /reading/lessons/{id}/exercises` | Optional UUID `Idempotency-Key`, optional `{"confirm_unknown_retry": true}`. One provider call. `201` `{preparation, exercise}`; `200` same-key replay; `502`/`504` stored failure or unknown outcome; `409` `{code}`: `preparation_in_progress`, `outcome_unknown`, `key_conflict`; `503` disabled; `404` |
| `GET /reading/preparations/{key}` | `{preparation, exercise}`; `404` nothing recorded under the key |

The public demo boundary does not expose these routes.

### A.18 Writing (Writing v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /writing/prompts` | `set`, `notice`, `prompts` (`id`, `format`, `style_level`, `title`, `prompt`, `requirements`, `word_min`, `word_max`, `example_draft`, `started_task_id`). No provider call |
| `POST /writing/prompts/{prompt_id}` | Starts the task for an authored prompt, without a draft. `201` new; `200` already started (`Idempotency-Replayed: true`); `404`; `409 prompt_conflict` |
| `GET /writing/tasks` | `tasks` (newest first: `task`, `versions`, `feedback`, `last_activity_at` — when the latest version was saved, `null` before the first) and `generation` |
| `POST /writing/tasks` | Body `{"title", "prompt", "requirements"?, "word_min"?, "word_max"?}` (unknown fields refused). `201` task view; `422` invalid |
| `GET /writing/tasks/{id}` | `task`, `drafts` (oldest first: `id`, `version`, `text`, `word_count`), `feedback` (newest first: `id`, `draft_id`, `status`, `failure_code`, `generator`, `content`), `requests` (newest first, with derived `state`), `generation`, `word_convention`. No provider call |
| `POST /writing/tasks/{id}/drafts` | Body `{"text"}`: the next immutable version (`201`). `409` `{code}`: `unchanged` (identical to the latest), `too_many_versions` (20); `422`; `404` |
| `POST /writing/drafts/{id}/feedback` | Optional UUID `Idempotency-Key`, optional `{"confirm_unknown_retry": true}`. One provider call for that version. `201` `{request, feedback}` with grounded corrections (`grounding`: `located` with `start`, `ambiguous`, `not_found`); `200` same-key replay; `502`/`504` stored failure or unknown outcome; `409` `{code}`: `request_in_progress`, `outcome_unknown`, `key_conflict`; `503` disabled; `404` |
| `GET /writing/feedback-requests/{key}` | `{request, feedback}`; `404` nothing recorded under the key |

A request has `id`, `operation_id`, `draft_id`, `after_unknown`, `started_at`,
`deadline_at`, `finished_at`, `state` (`in_progress`, `completed`, `failed`,
`unknown`) and `feedback_id`. The public demo boundary does not expose these
routes.

### A.19 Speaking (Speaking v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /speaking/prompts` | `set`, `notice`, `prompts` (`id`, `format`, `style_level`, `title`, `situation`, `requirements`, `seconds_min`, `seconds_max`, `started_exercise_id`, `authorship` (`authored` or `machine_unreviewed`), `brief_en`, `brief_zh` (null when the prompt has none)), `providers`, `limits`. No provider call; `started_pack_status` (`current`/`changed`/`removed`, null when not started) |
| `POST /speaking/prompts/{prompt_id}` | Starts the exercise for an authored prompt. `201` new; `200` already started (`Idempotency-Replayed: true`); `404`; `409 prompt_conflict` |
| `GET /speaking/exercises` | `exercises` (newest first: `exercise`, `takes`, `last_activity_at` — when the latest take was saved, `null` before the first) and `providers` |
| `GET /speaking/exercises/{id}` | `exercise`, `takes` (`id`, `number`, `audio_source`, `audio_mime`, `audio_bytes`, `audio_sha256`, `duration_ms`), `transcriptions` (`status`, `failure_code`, `transcriber`, `text`), `transcription_requests`, `transcripts` (`take_id`, `version`, `text`, `word_count`, `origin`, `transcription_id`), `feedback` (`transcript_id`, `status`, `failure_code`, `generator`, `content`), `feedback_requests`, `example_transcript`, `providers`, `limits`, `word_convention`. No provider call. `exercise` also has `prompt_set`, `content_fingerprint` and `pack_status`; each take has its derived `state`; `example_transcript` is null unless `pack_status` is `current`; `current_prompt` (`title`, `situation`, `requirements`, `seconds_min`, `seconds_max`, `content_fingerprint`) is the set's corrected wording when `pack_status` is `changed`, else null; `authorship` is the set prompt's (null once the set no longer has it); `brief_en`/`brief_zh` are null unless `pack_status` is `current` |
| `POST /speaking/exercises/{id}/takes` | Body `{"audio_source": "recording"\|"file"\|"none", "audio_mime"?, "audio_bytes"?, "audio_sha256"?, "duration_ms"?}`: metadata only, never audio (`201`). `409 too_many_takes` (20); `422`; `404`. The response adds `take_id` and `replayed`: the same audio (SHA-256) for the same exercise returns the existing take (`200`, `Idempotency-Replayed: true`); the same SHA-256 with other metadata is `409 take_conflict`; a typed save while the latest take is a typed take with no transcript returns that take (`200`, replayed) |
| `POST /speaking/takes/{id}/transcriptions` | Body `{"audio_base64", "audio_mime", "confirm_unknown_retry"?}` (at most 8 MiB of audio), optional UUID `Idempotency-Key`. One provider call; the audio is not stored. `201` `{request, transcription}`; `200` same-key replay; `502`/`504` stored failure or unknown outcome; `409` `{code}`: `request_in_progress`, `outcome_unknown`, `key_conflict`, `no_audio`; `413`; `422` refused before any call (type, size, magic bytes, not this take's audio); `503` disabled (before the body is read); `404` |
| `GET /speaking/transcription-requests/{key}` | `{request, transcription}`; `404` nothing recorded under the key |
| `POST /speaking/takes/{id}/transcripts` | Body `{"text", "transcription_id"?}`: the take's next confirmed version (`201`). `409` `{code}`: `unchanged`, `too_many_versions` (10); `422` (also a transcription that is not a completed transcription of this take); `404` |
| `POST /speaking/transcripts/{id}/feedback` | Optional UUID `Idempotency-Key`, optional `{"confirm_unknown_retry": true}`. One provider call for that version. `201` `{request, feedback}` with grounded improvements; `200` replay; `502`/`504`; `409` `{code}`: `request_in_progress`, `outcome_unknown`, `key_conflict`; `503` disabled; `404` |
| `GET /speaking/feedback-requests/{key}` | `{request, feedback}`; `404` nothing recorded under the key |
| `GET /speaking/practice` | `speaking_practice_v1`: `summary` (`prompts`, `started`, `takes`, `completed`, `exercises_completed`, `awaiting_transcript`, `awaiting_feedback`, `in_progress`, `failed`, `unknown`, `last_completed_at`), `queue` (`reason`, `priority` [ordinal], `prompt_id`, `title`, `exercise_id`, `take_id`, `take_number`, `state`, `improvements`, `since`, `request` [`transcription`/`feedback`/null], `request_enabled`, `pack_status` [null when not started]), `resume` (a queue item or null), `exercises` (`exercise`, `takes`, `completed`, `latest` attempt, `last_activity_at`), `providers`. Read-only, no provider call |
| `GET /speaking/export` | NDJSON (`application/x-ndjson`), one `speaking_attempt_export_v1` line per take: `exercise` {`id`, `prompt_id`, `prompt_set`, `content_fingerprint`, `pack_status`, `title`}, `take` (with `state`), `transcriptions`, `transcripts`, `feedback`. Never audio. Read-only |

A request has `id`, `operation_id`, `take_id` (transcription) or
`transcript_id` (feedback), `after_unknown`, `started_at`, `deadline_at`,
`finished_at`, `state` (`in_progress`, `completed`, `failed`, `unknown`) and
`result_id`. The public demo boundary does not expose these routes.

### A.20 Mistake Notebook (Mistake Notebook v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `POST /captures` with `source_ref` | See A.7. `422` for a reference that does not name a stored, completed item; `409 {"code": "source_already_saved", "entry_id"}` when that item is already a record |
| `GET /mistake-notebook/items` | Optional `skill` (`listening`, `reading`, `writing`, `speaking`) and `marked=true`. `items` (newest first: `entry_id`, `capture_id`, `saved_at`, `skill`, `source` {`type`, `record_id`, `item`, `attempt`}, `title`, `prompt`, `category`, `quote`, `reference`, `explanation_en`/`_zh`, `hint_en`/`_zh`, `link`, `record` {`original_input`, `original_context`}, `retry` {`marked`, `since`}, `source_status` (`resolved`, `missing`, `unusable`; only `resolved` items carry resolved fields), `reference_origin` (`authored` or `generated`), `generator`, `latest_version` (a newer reading passage or listening transcript version, else null), `starter_course` (the reading lesson or listening material is a starter course day, whoever wrote the exercise; the page then names the item "Starter course · <lesson title>")) and `unlinked_notice`. Read-only |
| `PUT /mistake-notebook/items/{entry_id}/retry` | Body `{"marked": true\|false}`. `200` `{item, changed}` (a row is appended only on a change); `404` not a notebook record; `422` missing `marked` |
| `GET /mistake-notebook/concepts` | `kind` = `grammar`, `vocabulary` or `unclassified`, optional `q` (library search syntax). `rule` (`concept_kind_view_v1`), `classified`, `truncated`, `concepts` (`concept_id`, `target`, `pedagogical_intent`, `scope`, `state`, `class`, `reason`, `kinds`, `supporting_unit_count`, `match_tier`). `400` for an unknown kind or an unsearchable query. Read-only |
| `GET /vocabulary` | Optional `q`. `vocabulary_v1`: `rule`, `query`, `tokens`, `saved` (every saved term), `items` (`concept_id`, `saved`, `saved_at`, `first_saved_at`, `concept` [identity and `state`, or null], `review_units`, `examples` [`unit_id`, `entry_id`, `extraction_id`, `extraction_version`, `saved_at`, `status` `current`/`not_current`/`missing`, `newer_extraction`, `term`, `kind`, `meaning`, `meanings` {`en`, `zh`}, `sentence`, `extractor`, `source` {`entry_id`, `original_input`, `original_context`, `created_at`}]). `400` for an unsearchable query. Read-only (§4.8.2) |
| `POST /content-error-reports` | `report_id` (8–80 characters, the client's idempotency key), `kind` (`reading`/`listening`), `content_id`, `title`, `location`, `category` (`wrong_answer`/`ambiguous`/`not_in_text`/`typo`/`bad_explanation`/`other`), `note` (at most 1000 characters), `excerpt`. `201` stored; `200` the same `report_id` with the same content again (`created` false); `409` the `report_id` with other content; `400` invalid. §4.8.3 |
| `GET /content-error-reports` | `content_error_reports_v1`: `count`, `reports` (newest first; the stored fields plus `id`, `created_at`). Read-only (§4.8.3) |
| `GET /content-error-reports/export` | The same list as a JSON download (`content-error-reports.json`) |
| `PUT /vocabulary/{concept_id}` | Body `{"unit_id": N}`. `200` `{item, changed, saved_now, example_added}`; a repeat changes nothing. `404` unknown Concept or unit; `409` `{error, code}` with `not_vocabulary`, `unit_not_supporting` or `concept_retired`; `400` bad body |
| `DELETE /vocabulary/{concept_id}` | `200` `{concept_id, saved: false, changed}`; a repeat is `changed: false`; `404` when the Concept was never saved. Examples and history are kept |
| `GET /saved-phrases` | `saved_phrases_v1`: `rule`, `saved`, `items` (`id`, `phrase`, `sentence`, `source_kind` `reading`/`listening`, `source_id` [passage / transcript id], `source_position`, `source_lesson_id` [the Reading lesson or Listening material id, the number My reports shows; null once the text is gone], `source_version` [the passage or transcript version in that lesson; null once the text is gone], `saved`, `saved_at`, `changed_at`), newest first; only phrases saved now. Read-only (§4.8.2) |
| `POST /saved-phrases` | Body `{phrase, sentence, source_kind, source_id, position}`. `200` `{item, changed}`; the same phrase in the same sentence (by `phrase_key_v1`) is `changed: false`. `400` for more than 6 words or 120 characters, a phrase not in its sentence, an unknown source kind or an unknown field; `410` when the passage or transcript `source_id` names no longer exists (removed with the starter course while its page stayed open; nothing is written) |
| `DELETE /saved-phrases/{id}` | `200` `{id, saved: false, changed}`; a repeat is `changed: false`; `404` unknown id. The phrase, its sentence and its source are kept |
| `GET /dictionary/status` | `{schema_version, format: "dictionary_v1", state: "disabled" \| "ready" \| "error", entries, message, source, licence, licence_url}` (the last three from a `LICENCE.txt` next to the file, else empty). `message` is the reason for `error` and never names the file path. Read-only; always `200` (§4.8.4) |
| `GET /dictionary/lookup` | `word` (required, at most 100 characters), `before` (optional, at most 100: the word in front on the page). `{schema_version, word, normalized, found, match: "" \| "exact" \| "accent_folded" \| "after_elision" \| "inflected", entries: [{word, pos, meanings}], forms: [{lemma, of, rules, entries}], noun_first}`; `entries` is `[]` when not found; `noun_first` when an article came before. `400` empty or too long; `503 {error, state, message}` when there is no usable dictionary. Read-only, never stored (§4.8.4) |
| `GET /entries/{id}/source` | `{entry_id, linked: true, item}` or `{entry_id, linked: false, notice}`; `404` unknown record. Read-only |

The public demo boundary does not expose these routes.

Review Today (§4.8.1):

| Route | Notes |
|---|---|
| `GET /review-today?zone=Z` | `review_today_v1`: `zone`, `today` (local day in Z; UTC when no zone; `400` unknown zone or a query string that cannot be parsed), `items` (`key`, `source` `speaking`/`notebook`, `reason` [a `speaking_practice_v1` reason or `retry_marked`], `priority`, `since`, `since_day`, `speaking` [a practice queue item] or `notebook` [a Mistake Notebook item], optional `also_entry_ids` [other marked records of the same workbook question], `schedule` [`class`, `due_day`, `rule`, `if_completed`/`if_missed`: `day`, `interval_days`, `rule`]), `history` (`notebook_items`, `speaking_exercises`, `speaking_takes`), `sources`. `503` when neither Speaking nor the notebook is configured. Read-only, no provider call |
| `GET /learning-week?zone=Z&weeks_ago=N` | `learning_week_v1`: `zone`, `from`, `to`, `days` [`day`, `production`, `reviewed`, `own_corrections`, `provider_feedback`], `totals` (+ `distinct_exercises`, `active_days`, `duplicates_ignored`), `sparse`, `min_for_shares`, `production_share` (null when sparse), `corrections` [`skill`, `title`, `version`, `prior_version`, `day`, `at`, ids], `sources`. `weeks_ago` (optional, 0–52, default 0) moves the seven days back that many weeks. `400` unknown zone, `weeks_ago` not a whole number in range (the message does not repeat it) or a query string that cannot be parsed; `503` not wired. Read-only, private |
| `GET /learning-week/repeated-mistakes?zone=Z&weeks_ago=N` | `repeated_mistakes_v1`: the correction categories that came back in the week ending `weeks_ago` weeks before today and the `weeks` (4) it is counted with. `rows` [`category`, `total`, `this_week`, `per_week` (oldest first), `confirmed`, `model_only`, `items` (newest first, at most `max_items` = 10: `skill`, `title`, `quote`, `suggestion`, `feedback_id`, `item` (1-based), `version`, `day`, `at`, `generator`, `confirmed`, and `task_id`/`draft_id` or `exercise_id`/`take_id`/`take_number`/`transcript_id`), `more`], `categorised`, `unlisted_categories`, `duplicates_ignored`, `ungrounded_ignored`, `too_few`, `uncategorised`, `unreadable`, `sources`, `from`, `to`, `week_from`, `min_times` (2), `min_for_pattern` (5). A mistake is one correction item of a completed Writing or Speaking feedback report; the category is the provider's, `confirmed` means the learner saved that item to the Mistake Notebook, and the same quote and category on the same draft or transcript version counts once (typographic and straight apostrophes are the same). An item whose quote the server did not find in the draft or transcript (`grounding` `not_found`) is not counted or listed: `ungrounded_ignored`. A category is listed when it occurs at least `min_times` times in the window, once of them in the selected week. Notebook items from Listening and Reading have no correction category: `uncategorised`, never guessed. Derived on every read, nothing stored; no share, level or score. Same `400`s as `/learning-week`; `503` not wired. Read-only, private, never in the public demo |
| `GET /learning-history/export-preview?transcripts=&notes=&entries=&entry_texts=&vocabulary=&saved_phrases=&phrase_texts=&starter_days=` | `header` (`format`, `included` {`transcripts`, `notes`, `audio`: false, `credentials`: false}, `never_exported`, `parts`, `counts`, `omitted_texts`), `footer` (`records`, `sha256`), `bytes`, `check_max_bytes` (the largest file the import preview reads), `files` [`format`, `extension`, `opens_as_text`, `app_import` `preview_only`/`none`]. `400` for `audio`/`credentials`, a non-boolean, `entry_texts` without `entries`, or `phrase_texts` without `saved_phrases`. Read-only |
| `GET /learning-history/export?transcripts=&notes=&entries=&entry_texts=&vocabulary=&saved_phrases=&phrase_texts=&starter_days=&format=ndjson\|text` | The NDJSON export (`application/x-ndjson`) or its readable text copy, as attachments. Read-only |
| `POST /learning-history/import-preview` | Body: an export file (≤ 8 MiB). `format`, `revision`, `uncompared_kinds`, `integrity` (`complete`/`truncated`/`corrupted`/`unchecked`/`unreadable`), `problems`, `counts`, `missing_fields`, `included`, `rows` [`line`, `kind`, `key`, `status` `new`/`same`/`conflict`/`untrusted`, `fields`, `resolution`], `new`, `same`, `conflicts`, `untrusted` (lines not compared because integrity failed), `writes: false`. `413` too large. Never writes |

### A.21 Mock Exam (Mock Exam v1)

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /exam/forms` | `schema_version`, `notice`, `pack`, `forms` (`id`, `title`, `section`, `duration_seconds`, `description`, `question_count`). Read-only |
| `GET /exam/sessions` | `server_now`, `sessions` newest first (`id`, `kind` `exam`/`retry`, `form_id`, `title`, `retry_of`, `state`, `started_at`, `deadline_at`, `question_count`, `result` {`correct`, `total`} once closed). Read-only |
| `POST /exam/sessions` | Body `{"form_id"}`, one UUID `Idempotency-Key` (`400` without). `201` new, `200` replay of that key, `409` another form under that key, `422` unknown form. Returns the view below |
| `GET /exam/sessions/{id}` | The view: `session` {`id`, `kind`, `form_id`, `title`, `retry_of`, `duration_seconds`, `started_at`, `deadline_at`, `forms_sha256`, `pack_sha256`}, `state` (`in_progress`, `submitted`, `expired`), `server_now`, `remaining_seconds`, `notice`, `passages`, `questions` (`position`, `passage_id`, `kind`, `question`, `choices`), `answers` (`position`, `choice`, `saved_at`), `result` (null while in progress; else `closed`, `closed_at`, `correct`, `total`, `items` with `choice`, `key`, `correct`, `explanation_en`/`_zh`, `why_wrong`, `evidence`, `source`). Read-only |
| `PUT /exam/sessions/{id}/answers/{position}` | Body `{"choice": n\|null}`. `200` {`position`, `choice`, `saved_at`, `server_now`, `remaining_seconds`}; an unchanged answer appends nothing. `409` {`code`: `exam_submitted`\|`exam_expired`, `exam`} when closed; `422` out of range |
| `POST /exam/sessions/{id}/submit` | Body `{"answers": {"1": n\|null, …}}`. `200` the closed view with `replayed` (true when the same final answers were already submitted); `409` {`code`: `already_submitted`\|`exam_expired`, `exam`} |
| `POST /exam/sessions/{id}/retries` | Body `{"position"}`, UUID `Idempotency-Key`. `201`/`200` replay: a one-question related session (`retry_seconds` = 120); `409` while the exam is in progress or when no related authored question is left |

The public demo boundary does not expose these routes.

### A.22 Sign-in (optional)

These routes exist only with `FLH_AUTH_MODE=session`; with `off` they return
`404`. They are not under the public demo allowlist.

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /auth/login` | The sign-in page (HTML form). Anonymous |
| `POST /auth/login` | Anonymous. Takes `{"password": "…"}` (JSON: `204` with the session cookie) or the sign-in page's form-encoded body (`303` to `/`). The browser boundary in front of it ([§10.3](#103-browser-request-boundary)) admits that form from the same origin or a trusted one; from another site it is `403`, and a browser body that is neither JSON nor this form is `415`. `400` invalid request; `401` wrong password; `429` with `Retry-After` after repeated failures from one client |
| `POST /auth/logout` | Ends the caller's session and clears the cookie, `204`. Needs a session or token (`401` otherwise) |
| `GET /auth/session` | `{"authenticated": true, "method": "session" or "token", "expires_at"}` (`expires_at` for a session only). `401` otherwise |

The session cookie is `HttpOnly` and `SameSite=Strict`, and `Secure` over HTTPS or
with `FLH_AUTH_COOKIE_SECURE=always`. A restart ends every session.

### A.23 Public demo

These routes exist only when the server runs as the public demo
([PUBLIC_DEMO.md](PUBLIC_DEMO.md)); a normal server answers `404`.

| Endpoint (also under `/api`) | Behaviour |
| --- | --- |
| `GET /knowledge-library/demo` | `knowledge_library_public_demo_v1`: `read_only`, `data`, the `artifact` identity, `query_policy`, `presets` (`id`, `label`, `text`) and lookup `counters` |
| `GET /knowledge-library/demo/semantic-search?preset=&state=&limit=` | The semantic search response for a preset's exact text. `400` missing `preset`, any other or repeated parameter; `404` unknown preset |
| `GET /knowledge-library/demo/hybrid-search?preset=&state=&limit=&depth=` | The same for hybrid search |

### A.24 Earlier-question lookup (FLH-158)

Rules are in [§3.10](#310-earlier-question-lookup-flh-158). Private workbench
only; it is not on the public demo allowlist.

```bash
curl 'localhost:8080/prior-questions?q=pourquoi+depuis'
# 200 -> {"schema_version":"prior_questions_v1","query":"pourquoi depuis",
#         "terms":["pourquoi","depuis"],"terms_truncated":false,"limit":10,
#         "total_matches":1,"truncated":false,"results":[{"entry_id":1,
#         "created_at":"...","original_input":"...","original_context":"",
#         "matched_terms":["depuis"],
#         "interpretation":{"analysis":{...},"effective":{...}},
#         "concepts":[{"concept_id":3,"target":"...","pedagogical_intent":"grammar",
#         "scope":"","state":"active","unit_id":9,"unit_canonical":"..."}]}]}
```

`interpretation` is `null` for an unanalyzed record, and its `effective.effective`
is `null` when the analysis was rejected. A text with no searchable term answers
`200` with empty `terms` and `results`. A blank, over-long or non-UTF-8 `q` is
`400`; an unwired server answers `503`. The response is `Cache-Control: no-store`.

### A.25 Starter course

Rules are in [§4.8.6](#486-starter-course-flh_starter_course_v1). Private workbench
only; it is not on the public demo allowlist. No route calls a provider.

```bash
curl localhost:8080/starter-course
# 200 -> {"pack":"flh_starter_course_v1","source":{"kind":"machine_authored",
#         "notice_en":"...","notice_zh":"..."},"imported":0,"total":45,
#         "days":[{"day":1,"level":"A2","theme_en":"...","theme_zh":"...",
#         "done":false,
#         "reading":{"title":"...","lesson_id":null,"last_activity_at":null},
#         "listening":{"title":"...","material_id":null,"last_activity_at":null},
#         "writing":{"title":"...","task_id":null,"last_activity_at":null}}, ...]}
curl -X POST localhost:8080/starter-course/import
# 201 when rows were added, 200 when all were present; the body above plus
# "added" and "already_present"
curl -X POST localhost:8080/starter-course/remove
# 200 -> the body above plus "removed" and "kept" (starter keys)
```

An unwired server answers `503`.
