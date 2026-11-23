// Namespace "membership" (en): every key starts with "membership.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Concept Review panels
  "membership.title": "Current membership",
  "membership.none": "No current SAME membership.",
  "membership.none.detail": "This unit belongs to no concept right now — it is unresolved (or was explicitly marked invalid).",
  "membership.authority": "Current membership (authority)",
  "membership.conceptId": "concept id",
  "membership.linkId": "in-force link id",
  "membership.updatedAt": "updated at",
  "membership.hint": "Read from the current-membership projection, not inferred from the event history below.",
} satisfies Record<string, string>;
