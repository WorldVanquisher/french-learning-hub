package writing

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

// R6-EXT-063 (owner decision 5: extend Anthropic one feature at a time;
// recommended default pending the owner's confirmation; chosen over Listening
// because Listening's provider is also tied to the daily pull, preparation and
// notification). The Anthropic generator keeps the Exam Writing v1 contract of
// the OpenAI one:
//   - the same trusted instruction and the same untrusted user payload (task,
//     prompt, content points, word range and count, draft);
//   - the same output (writing_feedback, here the input of one strict tool),
//     decoded with unknown fields refused (the model cannot claim grounding),
//     then domain.ValidateWritingFeedback; the server grounds every quote;
//   - the same error classes: timeout → ErrProviderTimeout; sent without a
//     usable answer → ErrProviderUnavailable + ErrOutcomeUnknown; output that
//     is not usable feedback (no tool call, truncated, schema) → ErrValidation;
//     other failures → ErrProviderUnavailable;
//   - provenance anthropic:<model>:writing_feedback_v1 (the prompt version).
// It is selected only by WRITING_PROVIDER=anthropic.

const feedbackToolName = "record_writing_feedback"

const anthropicToolInstruction = `

Output channel:
- Return the feedback by calling the record_writing_feedback tool exactly once, with the feedback object as its input.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.WritingFeedbackGenerator backed by the Anthropic Messages API.
type Anthropic struct {
	client *anthropic.Client
}

var _ domain.WritingFeedbackGenerator = (*Anthropic)(nil)

// NewAnthropic builds a generator from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name is the stored generator provenance.
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), domain.WritingFeedbackPromptVersion)
}

// Generate makes one provider call (no retry).
func (a *Anthropic) Generate(ctx context.Context, req domain.WritingFeedbackInput) (domain.WritingFeedbackContent, error) {
	var none domain.WritingFeedbackContent
	payload, err := userPayload(req)
	if err != nil {
		return none, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: domain.WritingFeedbackPromptVersion,
		System:   developerInstruction + anthropicToolInstruction,
		User:     string(payload),
		Tool: anthropic.Tool{
			Name:        feedbackToolName,
			Description: "Record focused feedback on this one draft: task fulfilment, clarity and at most eight corrections, each quoting the learner's words exactly.",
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
	return decodeFeedback(string(res.Input), req.Draft)
}

// userPayload is the untrusted user message shared by both providers.
func userPayload(req domain.WritingFeedbackInput) ([]byte, error) {
	return json.Marshal(map[string]any{
		"task":           "Give focused feedback on this one draft.",
		"title":          req.Title,
		"prompt":         req.Prompt,
		"content_points": req.Requirements,
		"word_range":     map[string]int{"min": req.WordMin, "max": req.WordMax},
		"word_count":     req.WordCount,
		"draft":          req.Draft,
	})
}

// decodeFeedback decodes a writing_feedback object strictly and validates it;
// shared by both providers. The model's own type has no grounding or position
// fields, so output that tries to claim a location is refused as an unknown
// field.
func decodeFeedback(text, draft string) (domain.WritingFeedbackContent, error) {
	var none domain.WritingFeedbackContent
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
	if err := domain.ValidateWritingFeedback(draft, &content); err != nil {
		return none, err
	}
	return content, nil
}
