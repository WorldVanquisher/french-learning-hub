// Namespace "explanationLanguage" (en): every key starts with "explanationLanguage.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Explanation languages (FLH-095): a reading preference, separate from the UI
  // language. Language names are endonyms in both catalogs.
  "explanationLanguage.label": "Explanation language",
  "explanationLanguage.both": "Both stored languages",
  "explanationLanguage.notSaved": "This explanation-language choice could not be saved in this browser; it applies until the page is reloaded.",
} satisfies Record<string, string>;
