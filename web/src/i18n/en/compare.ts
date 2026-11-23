// Namespace "compare" (en): every key starts with "compare.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "compare.region": "Compare before deciding",
  "compare.title": "Compare before deciding",
  "compare.none": "Select a concept below to see what it contains next to this unit. Selecting records nothing.",
  "compare.concept": "Selected concept #{id}",
  "compare.sameMeaning": "SAME files this unit under concept #{id} as one more piece of evidence. The unit, its statement and its original record stay unchanged; nothing is merged or deleted.",
  "compare.reassignMeaning": "This unit is currently filed under concept #{from}. SAME would move its membership to concept #{to}; the earlier decision stays in history and no unit or record is deleted.",
  "compare.newMeaning": "NEW CONCEPT instead creates a concept from the reviewed identity below; when this unit belongs to no concept yet, it becomes its first member. The unit itself is not changed.",
} satisfies Record<string, string>;
