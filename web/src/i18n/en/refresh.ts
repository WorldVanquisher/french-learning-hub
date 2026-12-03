// Namespace "refresh" (en): every key starts with "refresh.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  "refresh.refreshing": "Re-reading {what} from the server…",
  "refresh.refreshed": "{what} re-read from the server.",
  "refresh.failed": "Could not re-read {what} from the server ({message}). What is shown may be out of date; reload it before acting again.",
} satisfies Record<string, string>;
