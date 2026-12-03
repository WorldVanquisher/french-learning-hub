# Knowledge Library

Contract for read-only keyword library search, Concept detail, unit source.
Moved unchanged from `AGENTS.md` (lines 421–434 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## FLH-034 Knowledge Library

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
