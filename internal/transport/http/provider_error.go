package http

import (
	"errors"
	"net/http"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
)

// providerMessages are the public messages for analysis and extraction
// provider failures, by reason code. "%s" is the feature ("analysis" or
// "extraction"). provider_unavailable and provider_timeout keep their
// earlier wording. No message holds a key, header, provider body or learner
// text; the upstream status is logged by the provider client, not returned.
var providerMessages = map[llm.Reason]string{
	llm.ReasonAuthFailed:        " provider rejected the credentials; check the API key (and, for Anthropic, ANTHROPIC_WORKSPACE_ID)",
	llm.ReasonBilling:           " provider reported a billing or credit problem",
	llm.ReasonRateLimited:       " provider rate limit or quota reached; try again later",
	llm.ReasonModelUnavailable:  " provider does not offer the configured model; change OPENAI_MODEL or ANTHROPIC_MODEL",
	llm.ReasonRequestRejected:   " provider rejected the request; check the provider settings",
	llm.ReasonWorkspaceRequired: " provider requires a workspace for this API key; set ANTHROPIC_WORKSPACE_ID to the key's workspace",
	llm.ReasonUnavailable:       " provider unavailable",
	llm.ReasonTimeout:           " provider timed out",
	llm.ReasonRefused:           " provider declined the request",
	llm.ReasonInvalidOutput:     " provider returned output that does not match the contract",
}

// writeProviderError answers a provider failure of feature ("analysis" or
// "extraction") and reports whether err was one. The HTTP status is unchanged
// from earlier releases (504 timeout, 502 other provider failures, 422 output
// that breaks the contract); the body adds a stable "code".
func writeProviderError(w http.ResponseWriter, feature string, err error) bool {
	if err == nil {
		return false
	}
	reason := llm.ReasonOf(err)
	switch {
	case errors.Is(err, domain.ErrValidation):
		var pe *llm.ProviderError
		if !errors.As(err, &pe) {
			return false // not a provider error: the caller's own 422 path
		}
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error(), "code": string(llm.ReasonInvalidOutput)})
		return true
	case errors.Is(err, domain.ErrProviderTimeout):
		writeJSON(w, http.StatusGatewayTimeout, map[string]string{"error": feature + providerMessages[llm.ReasonTimeout], "code": string(llm.ReasonTimeout)})
		return true
	case errors.Is(err, domain.ErrProviderUnavailable):
		msg, ok := providerMessages[reason]
		if !ok {
			reason, msg = llm.ReasonUnavailable, providerMessages[llm.ReasonUnavailable]
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": feature + msg, "code": string(reason)})
		return true
	}
	return false
}
