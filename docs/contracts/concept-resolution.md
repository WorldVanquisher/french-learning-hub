# Knowledge concept resolution and annotation

Contract for Concepts, CURRENT SAME membership, relations, INVALID/DISTINCT, catalog discovery, annotation idempotency.
Moved unchanged from `AGENTS.md` (lines 94–140, 147–157, 161–171, 408–417 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## Implemented capability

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

## M10.6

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

## M10.7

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

## FLH-029 annotation idempotency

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
