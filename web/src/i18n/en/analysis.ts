// Namespace "analysis" (en): every key starts with "analysis.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // Analysis request
  "analysis.created": "Created analysis v{version} with {analyzer}. It is unreviewed until a human gives feedback.",
  "analysis.blocked": "Unavailable until the analysis versions have been re-read after the unknown outcome. Use Retry if the re-read failed, then check for a new version.",
  "analysis.label": "Request analysis",
  "analysis.confirm": "Create a new analysis version",
  "analysis.explain.store": "The server runs its configured analyzer on this record's original input and context and stores the result as a new, immutable analysis version. The record state then follows the new latest version, which is unreviewed. Earlier versions and their feedback are not changed.",
  "analysis.explain.provider": "The default local rule-based analyzer makes no external call. If the server is configured with an external analyzer ({setting}), this request calls it and may be billed. The request is sent once and never retried automatically.",
  "analysis.what": "analysis versions",
  "analysis.noResponse": "No response was received, so a new analysis may or may not have been created, and the configured analyzer may have been called.",
  "analysis.rejected": "No analysis was stored ({status}): {message}. The configured analyzer may have been called.",
  "analysis.failed": "The analysis request failed: {error}",
} satisfies Record<string, string>;
