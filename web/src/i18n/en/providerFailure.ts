// Namespace "providerFailure" (en): every key starts with "providerFailure.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
export const messages = {
  // R6 Workbooks: provider failure codes (R6-EXT-046). The raw server message stays as sent.
  "providerFailure.analysis": "No analysis was stored ({status}). {reason} Server message: {message}. The configured analyzer may have been called.",
  "providerFailure.extraction": "No extraction was stored {detail}. {reason} Nothing was retried; the extraction provider may have been called.",
  "providerFailure.code.provider_auth_failed": "The provider rejected the credentials: check the API key settings on the server.",
  "providerFailure.code.provider_billing": "The provider account has no credit or its billing is not set up.",
  "providerFailure.code.provider_rate_limited": "The provider is limiting requests: wait before asking again.",
  "providerFailure.code.provider_model_unavailable": "The provider does not offer the configured model: check the model setting on the server.",
  "providerFailure.code.provider_request_rejected": "The provider rejected the request: check the provider settings on the server.",
  "providerFailure.code.provider_workspace_required": "The provider key belongs to an organization and needs a workspace: set ANTHROPIC_WORKSPACE_ID on the server.",
  "providerFailure.code.provider_unavailable": "The provider could not be reached or answered with an error.",
  "providerFailure.code.provider_timeout": "The provider did not answer in time.",
  "providerFailure.code.provider_refused": "The provider declined to answer this input.",
  "providerFailure.code.invalid_output": "The provider's answer did not pass the server's checks, so it was not used.",
} satisfies Record<string, string>;
