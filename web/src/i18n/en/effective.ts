// Namespace "effective" (en): every key starts with "effective.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "effective.loading": "Loading the effective interpretation…",
  "effective.failed": "Could not load the effective interpretation: {message}",
  "effective.title": "Effective interpretation",
  "effective.rejected": "Rejected interpretation.",
  "effective.rejected.detail": "A human rejected this analysis, so it has no effective interpretation.",
  "effective.rejectedCategory": "Rejected category",
  "effective.rejectedExplanation": "Rejected explanation",
  "effective.category": "Category",
  "effective.explanation": "Explanation",
  "effective.unreviewed": "Unreviewed candidate: no human has accepted or corrected it.",
  "effective.originalCategory": "Original category",
  "effective.originalExplanation": "Original explanation",
} satisfies Record<string, string>;
