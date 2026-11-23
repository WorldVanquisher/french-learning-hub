// Namespace "resolution" (en): every key starts with "resolution.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "resolution.title": "Human decision",
  "resolution.same.current": "SAME (already current)",
  "resolution.same.reassign": "REASSIGN SAME → selected",
  "resolution.same.selected": "SAME → selected",
  "resolution.same.reassign.title": "Move this unit's current SAME membership to the selected concept (ReassignSame).",
  "resolution.same.title": "Resolve this unresolved unit SAME to the selected concept.",
  "resolution.new.title": "Create a new concept from the edited identity; seeds SAME only when the unit is unresolved.",
  "resolution.distinct.title": "Record that this unit is NOT the same learning identity as the selected concept (an explicit negative pair). Does not create or change SAME membership; the unit stays reviewable.",
  "resolution.invalid.title": "Mark this KnowledgeUnit an invalid candidate for concept resolution. Works for a freshly unresolved unit and also clears any current SAME membership.",
  "resolution.hint.selected": "SAME / BROADER / NARROWER / RELATED / DISTINCT act on the selected concept above.",
  "resolution.hint.unselected": "Select a concept above to enable SAME, the relation actions, and DISTINCT, or create a NEW CONCEPT.",
  "resolution.hint.rules": "BROADER / NARROWER / RELATED record a non-membership relation and DISTINCT records an explicit negative pair — none of these make the unit a SAME member, and all keep it reviewable. INVALID needs no selected concept: it marks the unit itself an invalid candidate (clearing any current SAME membership) and removes it from the queue. All decisions wait while one is being sent or while an earlier decision's outcome is still unknown.",
  "resolution.hint.keyedDisabled": "BROADER / NARROWER / RELATED / DISTINCT are disabled while browser storage cannot keep their operation keys.",
} satisfies Record<string, string>;
