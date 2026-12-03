import { ApiError } from "../api/client";
import { msg, type MessageKey, type MessageRef } from "../i18n";

// Provider failure codes (R6-EXT-046, extraction lane): analysis and extraction
// failures carry {"error": "...", "code": "..."}. The raw server message is
// never translated (FLH-083); the code gets an application-text explanation in
// the UI language. An unknown or missing code adds nothing.
const reasonKey: Record<string, MessageKey> = {
  provider_auth_failed: "providerFailure.code.provider_auth_failed",
  provider_billing: "providerFailure.code.provider_billing",
  provider_rate_limited: "providerFailure.code.provider_rate_limited",
  provider_model_unavailable: "providerFailure.code.provider_model_unavailable",
  provider_request_rejected: "providerFailure.code.provider_request_rejected",
  provider_workspace_required: "providerFailure.code.provider_workspace_required",
  provider_unavailable: "providerFailure.code.provider_unavailable",
  provider_timeout: "providerFailure.code.provider_timeout",
  provider_refused: "providerFailure.code.provider_refused",
  invalid_output: "providerFailure.code.invalid_output",
};

export const providerFailureCodes = Object.keys(reasonKey);

export function providerFailureReason(error: ApiError): MessageRef | null {
  const body = error.body;
  if (typeof body !== "object" || body === null || !("code" in body)) return null;
  const code = (body as { code: unknown }).code;
  if (typeof code !== "string" || !Object.prototype.hasOwnProperty.call(reasonKey, code)) return null;
  return msg(reasonKey[code]);
}
