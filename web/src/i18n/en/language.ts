// Namespace "language" (en): every key starts with "language.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "language.label": "Language",
  "language.notSaved": "This language choice could not be saved in this browser; it applies until the page is reloaded.",
  "language.loading": "Loading {language}…",
  "language.loadFailed": "{language} could not be loaded. Check the connection, then choose it again.",
} satisfies Record<string, string>;
