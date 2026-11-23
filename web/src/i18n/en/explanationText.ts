// Namespace "explanationText" (en): every key starts with "explanationText.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "explanationText.notRecorded": "language not recorded",
  "explanationText.missing.explanation.en": "No English explanation is stored for this version.",
  "explanationText.missing.explanation.zh": "No Chinese explanation is stored for this version.",
  "explanationText.missing.statement.en": "No English statement is stored for this unit.",
  "explanationText.missing.statement.zh": "No Chinese statement is stored for this unit.",
  "explanationText.basis.unreviewed": "generated; not yet reviewed",
  "explanationText.basis.reviewed": "generated; reviewed by a person in this language",
  "explanationText.basis.not_reviewed": "generated; not reviewed in this language",
  "explanationText.basis.corrected": "corrected by a person",
  "explanationText.basis.outdated": "generated before a correction in another language; may be outdated",
  "explanationText.basis.unavailable": "not stored",
  "explanationText.unspecifiedCorrection": "Correction (language not recorded)",
} satisfies Record<string, string>;
