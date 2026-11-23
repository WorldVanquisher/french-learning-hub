# R6-EXT-057: keep or strip the dash part of a grammar unit's canonical

Owner: extraction lane, R6-20261122 batch 2. Decision status: **keep (B), recommended default, pending the
owner's confirmation**. Implemented as tests only; no behaviour changed.

## The finding

In the 2026-11-22 acceptance run (mastermind, `claude-opus-5-5`, knowledge_extraction_v2), "depuis ou pendant ?"
produced one grammar unit with canonical `depuis vs pendant — durée`. R6-EXT-048 removes a trailing gloss label
(`— meaning`, `— sens`, …) only from **vocabulary** headwords, so the grammar label kept its dash part.

## What the canonical is used for

- **Concept identity.** `domain.DeriveCandidateIdentity` sets `target` = normalized canonical (trim, lowercase,
  collapse spaces) and `pedagogical_intent` = kind. The exact-signature resolver auto-SAMEs only on an equal
  signature.
- **Admission.** "exact duplicate" = same kind + normalized canonical, which is suppressed.
- **Retrieval evidence.** lexical/BM25/embedding text.

## Options

| | Option | Effect | Risk |
|---|---|---|---|
| A | Strip the dash part from grammar (and other non-vocabulary) labels too | `depuis vs pendant — durée` → `depuis vs pendant` | **Merges objectives.** `vouloir — présent` and `vouloir — subjonctif` would share one identity target and one duplicate key: the second unit would be suppressed and auto-SAMEd into the first Concept. The instruction's own label style (`"vouloir — présent"`) relies on the dash part. |
| B | **Keep** (today's behaviour) | Labels stay as the model wrote them | Two runs may word the same objective differently (`… — durée` vs no suffix), so the exact resolver does not auto-SAME them; a human links them in Concept Review (that is the documented v1 behaviour). |
| C | Strip only a list of "generic" words (`— durée`, `— usage`, …) | Partial | The list is a judgement per word; `aller — futur` vs `aller — durée`? Hard to keep conservative and model-independent. |

## Recommendation and what was done

**B, keep.** The vocabulary rule removes words that describe the *field* ("meaning"); a grammar label's dash part
describes the *objective*. Removing it changes identity, so it would need its own decision about existing
Concepts as well.

The wording drift that remains is handled where it starts. knowledge_extraction_v3 (R6-EXT-056, opt-in) asks for
one grammar unit for a depuis/pendant contrast, with a canonical that names both forms (example
`depuis vs pendant`).

Tests (`internal/extractor/normalize_test.go`):
- `TestNormalizeUnit_Canonical` now also pins `depuis vs pendant — durée`, `vouloir — subjonctif`,
  `aller — futur` (morphology) and `tu / vous — registre` (usage) as unchanged.
- `TestNormalizeUnit_GrammarLabelsStayDistinctIdentities` shows the reason: with stripping, two grammar objectives
  would get one signature. A vocabulary gloss label, by contrast, must not create a second identity.

If the owner picks A, the place to change is `normalizeUnit` in `internal/extractor/normalize.go`. That also
needs a decision on Concepts that already exist: no rewrite, no migration, and new units would no longer
auto-SAME to them.
