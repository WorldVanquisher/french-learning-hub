// Namespace "currency" (en): every key starts with "currency.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "currency.region": "Unit currency",
  "currency.none": "The record has no current extraction ({mode} selection), so this unit is not reviewable and gives no concept support. Its stored labels are shown for reference.",
  "currency.historical": "Historical unit.",
  "currency.historical.detail": "It belongs to extraction #{unitExtraction}, which is not the record's current extraction (#{current}, {mode} selection). Its stored labels are shown for reference; it is not reviewable and gives no concept support while another version is current.",
  "currency.current": "This unit belongs to the record's current extraction ({mode} selection).",
  "currency.changed": "The current extraction changed since the record was shown; return to the record and reload it.",
  "currency.unresolved": "It has no current SAME membership and is not INVALID.",
  "currency.openReview": "Open unit #{id} in Concept Review",
  "currency.notAwaiting": "It is {status}, so it is not awaiting review.",
} satisfies Record<string, string>;
