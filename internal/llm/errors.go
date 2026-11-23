// Package llm holds what the model-backed providers (OpenAI and Anthropic, for
// analysis and knowledge extraction) share: reason codes for failed provider
// calls, strict decoding of structured output, and usage logging.
//
// A ProviderError wraps the existing domain sentinels (ErrProviderUnavailable,
// ErrProviderTimeout or ErrValidation), so every errors.Is check and HTTP status
// in the application keeps working; the reason code is extra information the
// transport layer can expose. Nothing in this package ever holds an API key,
// request or response body, header value or learner text.
package llm

import (
	"errors"
	"fmt"
	"net/http"

	"french-learning-app/internal/domain"
)

// Reason is a stable, machine-readable code for why a provider call failed.
// Clients key behaviour on it; the wording of messages may change.
type Reason string

const (
	// ReasonAuthFailed: the provider rejected the credentials (HTTP 401/403),
	// for example an invalid, revoked or wrongly scoped API key.
	ReasonAuthFailed Reason = "provider_auth_failed"
	// ReasonBilling: the provider reported a billing or credit problem (402).
	ReasonBilling Reason = "provider_billing"
	// ReasonRateLimited: rate limit or quota reached (429).
	ReasonRateLimited Reason = "provider_rate_limited"
	// ReasonModelUnavailable: the configured model does not exist, was retired,
	// or is not available to this key (404/410).
	ReasonModelUnavailable Reason = "provider_model_unavailable"
	// ReasonRequestRejected: the provider refused the request as malformed or
	// incomplete (other 4xx).
	ReasonRequestRejected Reason = "provider_request_rejected"
	// ReasonWorkspaceRequired: the key is an organization key that is not
	// scoped to one workspace, and the request named none (Anthropic answers
	// 400 asking for the anthropic-workspace-id header). Fix: set
	// ANTHROPIC_WORKSPACE_ID.
	ReasonWorkspaceRequired Reason = "provider_workspace_required"
	// ReasonUnavailable: the provider could not be reached or failed (5xx,
	// overloaded, network failure, provider-side error object).
	ReasonUnavailable Reason = "provider_unavailable"
	// ReasonTimeout: the request deadline passed.
	ReasonTimeout Reason = "provider_timeout"
	// ReasonRefused: the model declined to answer.
	ReasonRefused Reason = "provider_refused"
	// ReasonInvalidOutput: the answer did not follow the output contract (not
	// JSON, missing or unexpected fields, no tool call, truncated).
	ReasonInvalidOutput Reason = "invalid_output"
)

// ProviderError is a classified provider failure. Status is the upstream HTTP
// status when there was one (0 otherwise). Detail is a fixed, non-secret
// phrase chosen by the code, never provider or learner text.
type ProviderError struct {
	Provider string
	Reason   Reason
	Status   int
	Detail   string
	// Unknown marks a request that was sent but got no usable answer (a
	// dropped connection or an unreadable body): the provider may have
	// finished and billed. errors.Is(err, domain.ErrOutcomeUnknown) then holds,
	// which the attempt-first features (writing, reading, …) record as an
	// unknown outcome (R6-EXT-063).
	Unknown bool
	base    error
}

func (e *ProviderError) Error() string {
	msg := fmt.Sprintf("%v: %s", e.base, e.Reason)
	if e.Status != 0 {
		msg += fmt.Sprintf(" (HTTP %d)", e.Status)
	}
	if e.Detail != "" {
		msg += ": " + e.Detail
	}
	return msg
}

// Unwrap returns the domain sentinel (or the wrapped validation error), so
// errors.Is(err, domain.ErrProviderUnavailable) and friends keep working, plus
// domain.ErrOutcomeUnknown when the outcome is unknown.
func (e *ProviderError) Unwrap() []error {
	if e.Unknown {
		return []error{e.base, domain.ErrOutcomeUnknown}
	}
	return []error{e.base}
}

// SentNoAnswer is a failure after the request left this process without a
// usable answer: provider unavailable, outcome unknown.
func SentNoAnswer(provider, detail string) *ProviderError {
	pe := Fail(provider, ReasonUnavailable, 0, detail)
	pe.Unknown = true
	return pe
}

// Fail builds a provider failure that maps to a gateway error: a timeout for
// ReasonTimeout, otherwise "provider unavailable".
func Fail(provider string, reason Reason, status int, detail string) *ProviderError {
	base := domain.ErrProviderUnavailable
	if reason == ReasonTimeout {
		base = domain.ErrProviderTimeout
	}
	return &ProviderError{Provider: provider, Reason: reason, Status: status, Detail: detail, base: base}
}

// HTTPFailure classifies a non-200 provider response by its status code.
func HTTPFailure(provider string, status int) *ProviderError {
	return Fail(provider, ReasonForStatus(status), status, fmt.Sprintf("provider returned HTTP %d", status))
}

// InvalidOutput is output that could not be used at all (not JSON, no tool
// call, truncated). It maps to a gateway error, as before.
func InvalidOutput(provider, detail string) *ProviderError {
	return Fail(provider, ReasonInvalidOutput, 0, detail)
}

// ContractViolation is output that parsed but breaks the output contract:
// unexpected or missing fields, or values the domain rejects. It wraps cause
// when cause is already a domain.ErrValidation, otherwise ErrValidation, so it
// maps to 422 exactly like other invalid model output.
func ContractViolation(provider, detail string, cause error) *ProviderError {
	base := domain.ErrValidation
	if cause != nil && errors.Is(cause, domain.ErrValidation) {
		base = cause
	}
	return &ProviderError{Provider: provider, Reason: ReasonInvalidOutput, Detail: detail, base: base}
}

// ReasonForStatus maps an upstream HTTP status to a reason code.
func ReasonForStatus(status int) Reason {
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return ReasonAuthFailed
	case status == http.StatusPaymentRequired:
		return ReasonBilling
	case status == http.StatusTooManyRequests:
		return ReasonRateLimited
	case status == http.StatusNotFound || status == http.StatusGone:
		return ReasonModelUnavailable
	case status == http.StatusRequestTimeout:
		return ReasonUnavailable
	case status >= 400 && status < 500:
		return ReasonRequestRejected
	default:
		return ReasonUnavailable
	}
}

// ReasonOf returns the reason code of err. A classified ProviderError gives
// its own reason; an unclassified provider error falls back to the sentinel it
// wraps; anything else returns "".
func ReasonOf(err error) Reason {
	var pe *ProviderError
	if errors.As(err, &pe) {
		return pe.Reason
	}
	switch {
	case errors.Is(err, domain.ErrProviderTimeout):
		return ReasonTimeout
	case errors.Is(err, domain.ErrProviderUnavailable):
		return ReasonUnavailable
	}
	return ""
}
