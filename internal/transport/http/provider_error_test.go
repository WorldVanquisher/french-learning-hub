package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
)

// R6-EXT-046: provider failures keep their HTTP status and add a stable code.
func TestCreateAnalysis_ProviderReasonCodes(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
		msg    string
	}{
		{"invalid key", llm.HTTPFailure("anthropic", 401), 502, "provider_auth_failed", "analysis provider rejected the credentials"},
		{"forbidden", llm.HTTPFailure("openai", 403), 502, "provider_auth_failed", "rejected the credentials"},
		{"rate limited", llm.HTTPFailure("openai", 429), 502, "provider_rate_limited", "rate limit or quota"},
		{"model retired", llm.HTTPFailure("openai", 404), 502, "provider_model_unavailable", "change OPENAI_MODEL or ANTHROPIC_MODEL"},
		{"bad request", llm.HTTPFailure("anthropic", 400), 502, "provider_request_rejected", "rejected the request"},
		{"workspace required", llm.Fail("anthropic", llm.ReasonWorkspaceRequired, 400, "x"), 502, "provider_workspace_required", "set ANTHROPIC_WORKSPACE_ID"},
		{"billing", llm.HTTPFailure("anthropic", 402), 502, "provider_billing", "billing"},
		{"server down", llm.HTTPFailure("anthropic", 503), 502, "provider_unavailable", "analysis provider unavailable"},
		{"network", llm.Fail("openai", llm.ReasonUnavailable, 0, "request failed"), 502, "provider_unavailable", "analysis provider unavailable"},
		{"refused", llm.Fail("anthropic", llm.ReasonRefused, 0, "x"), 502, "provider_refused", "declined"},
		{"not json", llm.InvalidOutput("openai", "malformed"), 502, "invalid_output", "does not match the contract"},
		{"timeout", llm.Fail("anthropic", llm.ReasonTimeout, 0, "x"), 504, "provider_timeout", "analysis provider timed out"},
		// Unclassified provider errors (other code paths) keep working.
		{"legacy unavailable", fmt.Errorf("%w: x", domain.ErrProviderUnavailable), 502, "provider_unavailable", "analysis provider unavailable"},
		{"legacy timeout", fmt.Errorf("%w: x", domain.ErrProviderTimeout), 504, "provider_timeout", "analysis provider timed out"},
		{"contract violation", llm.ContractViolation("openai", "1 unexpected field(s)", nil), 422, "invalid_output", "unexpected field"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &fakeAnalysisService{analyzeFn: func(context.Context, int64) (*domain.Analysis, error) {
				return nil, fmt.Errorf("analyze entry: %w", tc.err)
			}}
			rec := httptest.NewRecorder()
			newAnalysisServer(svc).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/entries/5/analysis", nil))
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d; body=%s", rec.Code, tc.status, rec.Body)
			}
			var body map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["code"] != tc.code || !strings.Contains(body["error"], tc.msg) {
				t.Fatalf("body = %v, want code %s and message containing %q", body, tc.code, tc.msg)
			}
			if strings.Contains(rec.Body.String(), "HTTP ") {
				t.Fatalf("upstream status detail must stay in the log, not the response: %s", rec.Body)
			}
		})
	}
}

// A domain validation error that is not from a provider keeps the old answer.
func TestCreateAnalysis_PlainValidationHasNoCode(t *testing.T) {
	svc := &fakeAnalysisService{analyzeFn: func(context.Context, int64) (*domain.Analysis, error) {
		return nil, fmt.Errorf("%w: category bad", domain.ErrValidation)
	}}
	rec := httptest.NewRecorder()
	newAnalysisServer(svc).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/entries/5/analysis", nil))
	if rec.Code != 422 || strings.Contains(rec.Body.String(), `"code"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body)
	}
}

func TestWriteProviderError_IgnoresOtherErrors(t *testing.T) {
	for _, err := range []error{nil, errors.New("x"), domain.ErrNotFound, fmt.Errorf("%w: y", domain.ErrValidation)} {
		if writeProviderError(httptest.NewRecorder(), "analysis", err) {
			t.Fatalf("handled %v", err)
		}
	}
}
