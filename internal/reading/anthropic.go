package reading

import (
	"context"
	"errors"
	"fmt"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// ANT-002 (owner decision E4: extend Anthropic one feature at a time, reading
// after Concept suggestions and writing feedback; recommended default pending
// the owner's confirmation). The Anthropic generator keeps the Exam Reading v1
// contract of the OpenAI one:
//   - the same trusted instruction (developerInstruction) and the same
//     untrusted user payload (task, title, paragraphs with their ids);
//   - the same output (the reading_exercise object, here the input of one
//     tool, sent without strict: D11), decoded with unknown fields refused, then
//     domain.ValidateReadingExercise against the exact passage version (known
//     paragraph ids, every evidence excerpt exactly once in its paragraph,
//     item counts and kinds);
//   - the same error classes, so the stored failure code and attempt outcome
//     match: timeout → ErrProviderTimeout (outcome unknown); sent without a
//     usable answer → ErrProviderUnavailable + ErrOutcomeUnknown; output that
//     is not a usable exercise (no tool call, truncated, schema, evidence) →
//     ErrValidation (invalid_output); other failures → ErrProviderUnavailable
//     with the llm reason (auth, rate limit, workspace required, …) in the log;
//   - provenance anthropic:<model>:reading_exercise_v1 (the prompt version).
// It is selected only by READING_PROVIDER=anthropic; nothing changes for
// disabled or openai.

// exerciseToolName is the one tool the Anthropic generator offers.
const exerciseToolName = "record_reading_exercise"

const anthropicToolInstruction = `

Output channel:
- Return the exercise by calling the record_reading_exercise tool exactly once, with {"items": [...]} as its input.
- That one call holds the whole exercise: 2 to 5 items, with exactly one main_idea item, at least one detail item and at most one inference item. One item alone is not a valid exercise.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.ReadingExerciseGenerator backed by the Anthropic Messages API.
type Anthropic struct {
	client *anthropic.Client
}

var _ domain.ReadingExerciseGenerator = (*Anthropic)(nil)

// NewAnthropic builds a generator from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name is the stored generator provenance.
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), domain.ReadingExercisePromptVersion)
}

// Generate makes one provider call (no retry). Errors never carry the key,
// headers, provider body or passage text.
func (a *Anthropic) Generate(ctx context.Context, req domain.ReadingGenerationRequest) (domain.ReadingExerciseContent, error) {
	var none domain.ReadingExerciseContent
	payload, err := userPayload(req)
	if err != nil {
		return none, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: domain.ReadingExercisePromptVersion,
		System:   developerInstruction + anthropicToolInstruction,
		User:     string(payload),
		Tool: anthropic.Tool{
			Name:        exerciseToolName,
			Description: "Record the whole reading exercise for this passage in one call: 2 to 5 items (exactly one main_idea, at least one detail, at most one inference), each citing paragraph ids and excerpts copied exactly from the passage.",
			InputSchema: anthropic.StrictSchema(OutputSchema()),
			// D11 (按推荐，待 owner 确认): not strict. With grammar-constrained
			// decoding the model twice returned an empty one-item skeleton for
			// an authored email passage; the same request without strict passed
			// (mastermind, 2026-11-23, n=1). decodeExercise still refuses
			// unknown fields, empty exercises and anything
			// ValidateReadingExercise rejects.
			NotStrict: true,
		},
	})
	if err != nil {
		// No tool call, two calls, truncated or malformed answer: the model gave
		// no usable exercise object, which the OpenAI generator also stores as
		// invalid_output.
		if llm.ReasonOf(err) == llm.ReasonInvalidOutput && !errors.Is(err, domain.ErrValidation) {
			var pe *llm.ProviderError
			detail := "no usable exercise object"
			if errors.As(err, &pe) && pe.Detail != "" {
				detail = pe.Detail
			}
			return none, llm.ContractViolation(anthropic.Provider, detail, nil)
		}
		return none, err
	}
	return decodeExercise(string(res.Input), req.Segments)
}
