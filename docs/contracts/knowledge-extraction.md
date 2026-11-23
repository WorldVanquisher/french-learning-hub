# Knowledge extraction and extraction selection

Contract for explicit extraction into KnowledgeUnits, admission, current-extraction selection mode.
Moved unchanged from `AGENTS.md` (lines 68–93, 397–404 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Implemented capability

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

## FLH-023 extraction selection mode

- GET/PUT/DELETE `/entries/{id}/current-extraction` retain `entry_id` and nullable
  `current_extraction_id`, adding `selection_mode` (`automatic`/`pinned`).
- PUT is a persistent pin, including a pin to latest. DELETE atomically removes
  only the mutable selection row and resumes latest-successful selection;
  repeated clear is 200 for an existing entry, unknown entry is 404. No successful
  extraction means automatic with null ID. No migration or label/history rewrite.
- Derived support/reviewability follow existing selection authority; the browser
  boundary covers DELETE on root and workbench-prefixed routes.
