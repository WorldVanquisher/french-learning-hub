package speaking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// SPEAKING_PROVIDER=anthropic: feedback only (transcription has no Anthropic
// provider). The Anthropic generator keeps the Speaking v1 contract of the
// OpenAI one, as the Writing adapter does (internal/writing/anthropic.go):
//   - the same trusted instruction and the same untrusted user payload (title,
//     situation, content points, expected duration, word count, confirmed
//     transcript, recorded duration when there is one); never audio;
//   - the same output (speaking_feedback, here the input of one strict tool),
//     decoded with unknown fields refused (the model cannot claim grounding or
//     a score), then domain.ValidateSpeakingFeedback, which refuses comments
//     about pronunciation or scores; the server grounds every quote;
//   - the Writing adapter's error classes (unlike the OpenAI generator, a
//     truncated or non-JSON answer is ErrValidation): timeout →
//     ErrProviderTimeout; sent without a usable answer → ErrProviderUnavailable + ErrOutcomeUnknown; output that
//     is not usable feedback (no tool call, truncated, schema) → ErrValidation;
//     other failures → ErrProviderUnavailable;
//   - provenance anthropic:<model>:speaking_feedback_v1 (the prompt version).
// One call per request: no retry and no fallback.

const feedbackToolName = "record_speaking_feedback"

const anthropicToolInstruction = `

Output channel:
- Return the feedback by calling the record_speaking_feedback tool exactly once, with the feedback object as its input.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.SpeakingFeedbackGenerator backed by the Anthropic
// Messages API.
type Anthropic struct {
	client *anthropic.Client
}

var _ domain.SpeakingFeedbackGenerator = (*Anthropic)(nil)

// NewAnthropic builds a feedback generator from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name is the stored generator provenance.
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), domain.SpeakingFeedbackPromptVersion)
}

// Generate makes one provider call for one confirmed transcript (no retry).
// Errors never carry the key, headers, provider body or the transcript.
func (a *Anthropic) Generate(ctx context.Context, in domain.SpeakingFeedbackInput) (domain.SpeakingFeedbackContent, error) {
	var none domain.SpeakingFeedbackContent
	payload, err := anthropicUserPayload(in)
	if err != nil {
		return none, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: domain.SpeakingFeedbackPromptVersion,
		System:   developerInstruction + anthropicToolInstruction,
		User:     string(payload),
		Tool: anthropic.Tool{
			Name:        feedbackToolName,
			Description: "Record focused feedback on this one confirmed transcript: task fulfilment, clarity and at most four improvements, each quoting the learner's words exactly.",
			InputSchema: anthropic.StrictSchema(OutputSchema()),
		},
	})
	if err != nil {
		// An answer arrived but holds no usable feedback object: the OpenAI
		// generator stores the same case as invalid_output.
		if llm.ReasonOf(err) == llm.ReasonInvalidOutput && !errors.Is(err, domain.ErrValidation) {
			return none, llm.ContractViolation(anthropic.Provider, "no usable feedback object", nil)
		}
		return none, err
	}
	return decodeToolFeedback(string(res.Input), in.Transcript)
}

// anthropicUserPayload is the untrusted user message. It must stay equal to the
// one OpenAI.Generate builds; a test compares the two requests.
func anthropicUserPayload(in domain.SpeakingFeedbackInput) ([]byte, error) {
	payload := map[string]any{
		"task":           "Give focused feedback on this one confirmed transcript of a spoken answer.",
		"title":          in.Title,
		"situation":      in.Situation,
		"content_points": in.Requirements,
		"expected_seconds": map[string]int{
			"min": in.SecondsMin, "max": in.SecondsMax,
		},
		"word_count": in.WordCount,
		"transcript": in.Transcript,
	}
	if in.DurationMS > 0 {
		payload["recorded_seconds"] = (in.DurationMS + 500) / 1000
	}
	return json.Marshal(payload)
}

// decodeToolFeedback decodes the tool input strictly and validates it, as
// OpenAI.Generate does with its structured output. The model's own type has no
// grounding, position, pronunciation or score field, so output that tries to
// send one is refused as an unknown field.
func decodeToolFeedback(text, transcript string) (domain.SpeakingFeedbackContent, error) {
	var none domain.SpeakingFeedbackContent
	var out modelFeedback
	dec := json.NewDecoder(strings.NewReader(text))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&out); err != nil {
		return none, fmt.Errorf("%w: structured output does not match the feedback schema", domain.ErrValidation)
	}
	if dec.More() {
		return none, fmt.Errorf("%w: structured output has trailing content", domain.ErrValidation)
	}
	content := out.toContent()
	if err := domain.ValidateSpeakingFeedback(transcript, &content); err != nil {
		return none, err
	}
	return content, nil
}
