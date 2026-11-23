# Retrieval evaluation and comparison

Contract for M12 retrievers and evaluation policy, M13-A0 comparison, M13-A1 Experiment Dashboard.
Moved unchanged from `AGENTS.md` (lines 189–200, 204–221, 225–241, 245–267, 271–289, 293–303 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## M12-A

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

## M12-B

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

## M12-C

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

## M12-D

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

## M13-A0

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

## M13-A1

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
