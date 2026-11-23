package llm

import (
	"context"
	"errors"
	"log"
)

// Logf is the logging function shape used by the providers; log.Printf fits.
type Logf func(format string, args ...any)

// DefaultLogf is the standard logger; providers use it unless a test supplies
// its own.
func DefaultLogf(format string, args ...any) { log.Printf(format, args...) }

// Usage is the token count one provider call reported. Present is false when
// the response carried no usage object.
type Usage struct {
	InputTokens              int
	OutputTokens             int
	CacheCreationInputTokens int
	CacheReadInputTokens     int
	Present                  bool
}

// LogUsage writes one line with the numbers only: provider, model, contract
// and token counts. It is called once per answered request, also when the
// answer is later rejected, because those tokens were billed too.
func LogUsage(logf Logf, provider, model, contract string, u Usage) {
	if logf == nil {
		return
	}
	if !u.Present {
		logf("provider usage: provider=%s model=%q contract=%s usage=absent", provider, model, contract)
		return
	}
	logf("provider usage: provider=%s model=%q contract=%s input_tokens=%d output_tokens=%d cache_creation_input_tokens=%d cache_read_input_tokens=%d",
		provider, model, contract, u.InputTokens, u.OutputTokens, u.CacheCreationInputTokens, u.CacheReadInputTokens)
}

// LogFailure writes one line for a failed provider call: provider, model,
// contract, upstream status and reason code. It never logs a body, header,
// key or learner text. A nil err logs nothing.
func LogFailure(logf Logf, provider, model, contract string, err error) {
	if logf == nil || err == nil {
		return
	}
	status := 0
	var pe *ProviderError
	if errors.As(err, &pe) {
		status = pe.Status
	}
	reason := ReasonOf(err)
	if reason == "" {
		reason = ReasonInvalidOutput // a validation error from the domain rules
	}
	logf("provider call failed: provider=%s model=%q contract=%s status=%d reason=%s", provider, model, contract, status, reason)
}

type usageSinkKey struct{}

// WithUsageSink returns a context whose provider calls report their usage to
// sink, once per answered request (the R6-EXT-032 budget runner meters spend
// this way). Nothing else changes: the usage line is still logged.
func WithUsageSink(ctx context.Context, sink func(provider, model string, u Usage)) context.Context {
	return context.WithValue(ctx, usageSinkKey{}, sink)
}

// ReportUsage hands u to the context's sink, if any.
func ReportUsage(ctx context.Context, provider, model string, u Usage) {
	if sink, ok := ctx.Value(usageSinkKey{}).(func(provider, model string, u Usage)); ok && sink != nil {
		sink(provider, model, u)
	}
}
