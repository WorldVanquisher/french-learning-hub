// Namespace "sections" (en): every key starts with "sections.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "sections.side.mine": "What I got wrong",
  "sections.side.authored": "Authored reference (written by its author, not reviewed)",
  "sections.side.generated": "System suggestion from {generator} (no person reviewed it)",
  "sections.side.unknownGenerator": "an unrecorded generator",
  "sections.source.missing": "The stored source of this record can no longer be read ({type} #{record}, item {n}). Your record is unchanged; nothing is guessed in its place.",
  "sections.source.unusable": "The stored source of this record no longer yields that item ({type} #{record}, item {n}). Your record is unchanged; nothing is guessed in its place.",
  "sections.source.newer": "The source now has version {version}. This item is shown as it was saved.",
  "sections.source.newerRevision": "This script now has revision {version}. This item is shown as it was saved.",
  "sections.retry.leftOut.one": "{count} marked item is left out: its source can no longer be read.",
  "sections.retry.leftOut.other": "{count} marked items are left out: their sources can no longer be read.",
  "sections.origin.reading": "Opened from the Mistake Notebook for question {n} of exercise #{exercise} (passage version {version}).",
  "sections.origin.listening": "Opened from the Mistake Notebook for question {n} of exercise #{exercise} (transcript version {version}).",
  "sections.origin.script": "Opened from the Mistake Notebook for question {n} of revision {version}.",
  "sections.origin.shown": "Question {n} is marked below.",
  "sections.origin.newer": "This lesson now shows version {version}, so that question is not shown here; the saved item is kept exactly as it was in the Mistake Notebook.",
  "sections.origin.newerRevision": "This lesson now shows revision {version}, so that question is not shown here; the saved item is kept exactly as it was in the Mistake Notebook.",
  "sections.origin.elsewhere": "That exercise is not the one shown now; the saved item is kept exactly as it was in the Mistake Notebook.",
} satisfies Record<string, string>;
