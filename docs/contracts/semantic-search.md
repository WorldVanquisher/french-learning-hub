# Persistent semantic search and local E5 service

Contract for optional Qdrant semantic search, index runs, query envelope, `tools/embedding/e5/`.
Moved unchanged from `AGENTS.md` (lines 449–462, 466–475, 479–493 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## FLH-040 persistent semantic search (owner-authorized for that milestone only)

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
  experiments, RAG, training and automatic SAME remain deferred. The explicit
  hybrid search (FLH-071, GET `/knowledge-library/hybrid-search`) is implemented.
  Contract: `docs/ARCHITECTURE.md` §9.3, §9.4 and `docs/SEMANTIC_SEARCH.md`.

## FLH-042 semantic index run consistency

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

## FLH-054 search query envelope and local E5 service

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
