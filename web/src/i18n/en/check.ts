// Namespace "check" (en): every key starts with "check.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "check.receiptCommitted": "This request committed event #{event}. This historical result is separate from current authority.",
  "check.receiptMismatch": "Receipt does not match the saved operation.",
  "check.receiptUnknown": "Receipt unknown. The original request may still commit; retry only with its saved key and payload.",
  "check.same.found": "The unit's current SAME membership is concept #{id} (link #{link}).",
  "check.same.otherConcept": "The unit's current SAME membership is concept #{id}, not #{wanted}.",
  "check.same.none": "The unit has no current SAME membership.",
  "check.new.exists": "Concept #{id} with this identity exists.",
  "check.new.missing": "No concept with this identity exists.",
  "check.new.matches": "The unit now belongs to concept #{id} (\"{target}\"), matching the drafted identity.",
  "check.new.differs": "The unit now belongs to concept #{id} (\"{target}\"), whose identity differs from the draft.",
  "check.relation.found": "A new {relation} event #{event} for this unit is stored.",
  "check.relation.missing": "No {relation} event newer than the one before sending is stored.",
  "check.distinct.found": "A new DISTINCT event #{event} is stored.",
  "check.distinct.missing": "No DISTINCT event newer than the one before sending is stored.",
  "check.invalid.found": "The unit is INVALID (judgment #{judgment}).",
  "check.invalid.missing": "The unit is not INVALID.",
} satisfies Record<string, string>;
