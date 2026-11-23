// Namespace "inspection" (en): every key starts with "inspection.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Unit inspection and Annotation Inspector
  "inspection.heading": "Unit #{unit} from record #{record}",
  "inspection.hint": "Opening this view records nothing. Only an explicit, confirmed correction below writes.",
  "inspection.loading": "Loading the unit's annotation…",
  "inspection.notFound": "Unit #{id} was not found on the server. Return to the record and reload its extractions.",
  "inspection.failed": "Could not load unit #{id}: {message}",
} satisfies Record<string, string>;
