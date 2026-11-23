// Namespace "version" (en): every key starts with "version.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Analysis versions (shared by the record detail and feedback)
  "version.latestTag": "(latest version)",
  "version.historicalTag": "(historical version; latest is v{latest})",
} satisfies Record<string, string>;
