# Entries, analyses, feedback and projections

Contract for learner-authored Entry, versioned Analysis and Analyzer, immutable feedback, effective analysis, learning inventory.
Moved unchanged from `AGENTS.md` (lines 19–41, 307–315 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Implemented capability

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

## v1.0 Entry ownership cleanup

- `Entry` is the learner-authored source record only: ID, original input/context,
  and timestamps. It has no active AI metadata fields.
- Versioned `Analysis` is the sole active machine-interpretation authority;
  Feedback, Effective Analysis, and Inventory retain their existing ownership.
- Migration 001 remains unchanged. Its nullable Entry metadata columns are legacy
  physical storage kept only for historical-schema compatibility; normal Entry
  repository reads/writes and Entry HTTP responses ignore them.
- Do not add a replacement Entry metadata path, synthesize Analysis values into
  Entry responses, migrate legacy column values, or rewrite migration history.
