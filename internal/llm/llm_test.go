package llm

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"french-learning-app/internal/domain"
)

func TestReasonForStatus(t *testing.T) {
	cases := map[int]Reason{
		400: ReasonRequestRejected, 401: ReasonAuthFailed, 402: ReasonBilling, 403: ReasonAuthFailed,
		404: ReasonModelUnavailable, 408: ReasonUnavailable, 410: ReasonModelUnavailable,
		413: ReasonRequestRejected, 422: ReasonRequestRejected, 429: ReasonRateLimited,
		500: ReasonUnavailable, 502: ReasonUnavailable, 503: ReasonUnavailable, 529: ReasonUnavailable,
	}
	for status, want := range cases {
		if got := ReasonForStatus(status); got != want {
			t.Errorf("ReasonForStatus(%d) = %s, want %s", status, got, want)
		}
	}
}

func TestProviderErrorKeepsDomainSentinels(t *testing.T) {
	if err := HTTPFailure("openai", 401); !errors.Is(err, domain.ErrProviderUnavailable) || errors.Is(err, domain.ErrProviderTimeout) {
		t.Fatalf("401 should wrap ErrProviderUnavailable only: %v", err)
	}
	if err := Fail("anthropic", ReasonTimeout, 0, "x"); !errors.Is(err, domain.ErrProviderTimeout) {
		t.Fatalf("timeout should wrap ErrProviderTimeout: %v", err)
	}
	if err := InvalidOutput("openai", "x"); !errors.Is(err, domain.ErrProviderUnavailable) {
		t.Fatalf("unusable output stays a gateway error: %v", err)
	}
	cause := fmt.Errorf("%w: category bad", domain.ErrValidation)
	cv := ContractViolation("openai", "output failed domain validation", cause)
	if !errors.Is(cv, domain.ErrValidation) || errors.Is(cv, domain.ErrProviderUnavailable) {
		t.Fatalf("contract violation should be a validation error: %v", cv)
	}
	if ReasonOf(cv) != ReasonInvalidOutput {
		t.Fatalf("reason = %s", ReasonOf(cv))
	}
	if !strings.Contains(cv.Error(), "category bad") {
		t.Fatalf("validation detail lost: %v", cv)
	}
	// Wrapped again by the application layer, the reason is still found.
	wrapped := fmt.Errorf("analyze entry: %w", HTTPFailure("openai", 429))
	if ReasonOf(wrapped) != ReasonRateLimited {
		t.Fatalf("ReasonOf(wrapped) = %s", ReasonOf(wrapped))
	}
	// Unclassified provider errors still map by sentinel.
	if ReasonOf(fmt.Errorf("%w: x", domain.ErrProviderUnavailable)) != ReasonUnavailable {
		t.Fatal("unclassified unavailable")
	}
	if ReasonOf(fmt.Errorf("%w: x", domain.ErrProviderTimeout)) != ReasonTimeout {
		t.Fatal("unclassified timeout")
	}
	if ReasonOf(errors.New("other")) != "" {
		t.Fatal("non-provider error must have no reason")
	}
}

type pair struct {
	A string  `json:"a"`
	B *string `json:"b"`
	N float64 `json:"n"`
}

var pairShape = Shape{Required: []string{"a", "b", "n"}, Nullable: []string{"b"}}

func TestDecodeStrict(t *testing.T) {
	var ok pair
	if err := DecodeStrict([]byte(`{"a":"x","b":null,"n":0.5}`), &ok, pairShape); err != nil {
		t.Fatalf("valid object rejected: %v", err)
	}
	if ok.A != "x" || ok.B != nil || ok.N != 0.5 {
		t.Fatalf("decoded %+v", ok)
	}
	bad := map[string]string{
		"extra key":          `{"a":"x","b":null,"n":1,"secret_field":"learner text"}`,
		"missing key":        `{"a":"x","b":null}`,
		"null not allowed":   `{"a":null,"b":null,"n":1}`,
		"wrong type":         `{"a":"x","b":null,"n":"0.5"}`,
		"not an object":      `["a"]`,
		"null object":        `null`,
		"trailing data":      `{"a":"x","b":null,"n":1} {"a":"y"}`,
		"nested extra field": `{"a":"x","b":null,"n":1,"a2":{}}`,
	}
	for name, in := range bad {
		var p pair
		err := DecodeStrict([]byte(in), &p, pairShape)
		if err == nil {
			t.Errorf("%s: accepted", name)
			continue
		}
		if strings.Contains(err.Error(), "secret_field") || strings.Contains(err.Error(), "learner text") {
			t.Errorf("%s: error echoes model output: %v", name, err)
		}
	}
	// Shape errors are distinguishable from syntax errors.
	var p pair
	if err := DecodeStrict([]byte(`{"a":"x","b":null,"n":1,"z":1}`), &p, pairShape); !errors.Is(err, ErrShape) {
		t.Fatalf("extra key should be ErrShape: %v", err)
	}
	if err := DecodeStrict([]byte(`not json`), &p, pairShape); err == nil || errors.Is(err, ErrShape) {
		t.Fatalf("syntax error should not be ErrShape: %v", err)
	}
}

func TestLogLinesCarryNumbersOnly(t *testing.T) {
	var lines []string
	logf := func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	LogUsage(logf, "anthropic", "m-1", "knowledge_extraction_v2", Usage{InputTokens: 120, OutputTokens: 45, CacheReadInputTokens: 3, Present: true})
	LogUsage(logf, "openai", "m-2", "c", Usage{})
	LogFailure(logf, "openai", "m-2", "c", HTTPFailure("openai", 401))
	LogFailure(logf, "openai", "m-2", "c", nil)
	if len(lines) != 3 {
		t.Fatalf("lines = %q", lines)
	}
	if !strings.Contains(lines[0], "input_tokens=120 output_tokens=45") || !strings.Contains(lines[0], "cache_read_input_tokens=3") {
		t.Errorf("usage line: %s", lines[0])
	}
	if !strings.Contains(lines[1], "usage=absent") {
		t.Errorf("absent usage line: %s", lines[1])
	}
	if !strings.Contains(lines[2], "status=401 reason=provider_auth_failed") {
		t.Errorf("failure line: %s", lines[2])
	}
}

// A request that left the process without a usable answer is both a gateway
// failure and an unknown outcome, so attempt-first features record "unknown"
// instead of a plain failure; Fail alone never claims an unknown outcome.
func TestSentNoAnswerIsUnavailableWithUnknownOutcome(t *testing.T) {
	err := SentNoAnswer("openai", "connection reset after send")
	if err.Provider != "openai" || err.Reason != ReasonUnavailable || err.Status != 0 || !err.Unknown {
		t.Fatalf("SentNoAnswer fields: provider=%q reason=%s status=%d unknown=%v", err.Provider, err.Reason, err.Status, err.Unknown)
	}
	if !errors.Is(err, domain.ErrProviderUnavailable) || !errors.Is(err, domain.ErrOutcomeUnknown) {
		t.Fatalf("SentNoAnswer must wrap ErrProviderUnavailable and ErrOutcomeUnknown: %v", err)
	}
	if errors.Is(err, domain.ErrProviderTimeout) {
		t.Fatalf("SentNoAnswer is not a timeout: %v", err)
	}
	if wrapped := fmt.Errorf("write feedback: %w", err); ReasonOf(wrapped) != ReasonUnavailable {
		t.Fatalf("ReasonOf(wrapped SentNoAnswer) = %s", ReasonOf(wrapped))
	}
	if got := err.Error(); !strings.HasSuffix(got, ": connection reset after send") || strings.Contains(got, "HTTP") {
		t.Fatalf("SentNoAnswer message = %q", got)
	}
	for _, reason := range []Reason{ReasonUnavailable, ReasonTimeout, ReasonRateLimited} {
		if plain := Fail("openai", reason, 0, "x"); plain.Unknown || errors.Is(plain, domain.ErrOutcomeUnknown) {
			t.Fatalf("Fail(%s) must not claim an unknown outcome: %v", reason, plain)
		}
	}
}
