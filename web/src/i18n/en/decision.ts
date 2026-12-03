// Namespace "decision" (en): every key starts with "decision.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Concept Review decisions (the decision vocabulary stays untranslated)
  "decision.label.same": "SAME → concept #{id}",
  "decision.label.reassign": "REASSIGN SAME → concept #{id}",
  "decision.label.new": "NEW CONCEPT \"{target}\"",
  "decision.label.newSame": "NEW CONCEPT \"{target}\" with SAME",
  "decision.label.relation": "{relation} → concept #{id}",
  "decision.label.distinct": "DISTINCT from concept #{id}",
  "decision.label.invalid": "INVALID",
  "decision.risk.keyed": "Retry uses the saved key and payload; the server appends at most once. An unknown receipt does not mean canceled.",
  "decision.risk.append": "Each submission of this decision appends a new event, so sending it again after the first was stored records it twice.",
  "decision.risk.new": "If the first request created the concept, the server refuses an identical second one, but the unit may already belong to it.",
  "decision.risk.same": "If the first request was stored, the unit already belongs to that concept; the server refuses or repeats the same membership.",
  "decision.risk.invalid": "If the first request was stored, the unit is already INVALID; the server does not record it twice.",
  "decision.sent.same": "Recorded SAME → concept #{id}.",
  "decision.sent.newSame": "Created concept #{id} and seeded SAME.",
  "decision.sent.new": "Created concept #{id} (membership unchanged; use REASSIGN to move it).",
  "decision.sent.relationKeyed": "Recorded {relation} event #{event} for concept #{id} (historical request result; current authority refreshed separately).",
  "decision.sent.relation": "Recorded {relation} → concept #{id}.",
  "decision.sent.distinctKeyed": "Recorded DISTINCT event #{event} for concept #{id} (historical request result; current authority refreshed separately).",
  "decision.sent.distinct": "Recorded DISTINCT: unit is NOT concept #{id}. Pick another concept, create a NEW one, or mark INVALID.",
  "decision.sent.invalid": "Marked the unit INVALID: removed from the review queue.",
} satisfies Record<string, string>;
