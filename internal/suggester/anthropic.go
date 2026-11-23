package suggester

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// R6-EXT-061 (owner decision 5: extend Anthropic one feature at a time;
// recommended default pending the owner's confirmation). The Anthropic
// suggester keeps the FLH-097 contract of the OpenAI one:
//   - the same trusted instruction (developerInstruction) and the same
//     untrusted user payload (task + units with their candidates);
//   - the same output (the concept_suggestions object, here as the input of
//     one strict tool) and the same validation against the request
//     (domain.ValidateSuggestionProposals);
//   - the same error classes for the run's stored failure code: timeout →
//     provider_timeout; output that is not a usable suggestions object →
//     invalid_output (domain.ErrValidation); anything else → unavailable;
//   - provenance anthropic:<model>:concept_suggestion_v1.
// It is selected only by SUGGESTION_PROVIDER=anthropic; nothing changes for
// disabled or openai.

// suggestionsToolName is the one tool the Anthropic suggester offers.
const suggestionsToolName = "record_concept_suggestions"

const anthropicToolInstruction = `

Output channel:
- Return the result by calling the record_concept_suggestions tool exactly once, with {"suggestions": [...]} as its input.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.ConceptSuggester backed by the Anthropic Messages API.
type Anthropic struct {
	client *anthropic.Client
}

var _ domain.ConceptSuggester = (*Anthropic)(nil)

// NewAnthropic builds an Anthropic suggester from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name is the stored generator provenance.
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), domain.ConceptSuggestionPromptVersion)
}

// Suggest makes one provider call for the batch (no retry).
func (a *Anthropic) Suggest(ctx context.Context, req domain.SuggestionRequest) ([]domain.SuggestionProposal, error) {
	userPayload, err := userPayload(req)
	if err != nil {
		return nil, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: domain.ConceptSuggestionPromptVersion,
		System:   developerInstruction + anthropicToolInstruction,
		User:     string(userPayload),
		Tool: anthropic.Tool{
			Name:        suggestionsToolName,
			Description: "Record, for each unit, whether it is the same learning objective as one of its candidate concepts.",
			InputSchema: anthropic.StrictSchema(OutputSchema()),
		},
	})
	if err != nil {
		// No tool call, two calls, truncated output: the model gave no usable
		// suggestions object, which the OpenAI suggester also stores as
		// invalid_output.
		if llm.ReasonOf(err) == llm.ReasonInvalidOutput && !errors.Is(err, domain.ErrValidation) {
			var pe *llm.ProviderError
			detail := "no usable suggestions object"
			if errors.As(err, &pe) && pe.Detail != "" {
				detail = pe.Detail
			}
			return nil, llm.ContractViolation(anthropic.Provider, detail, nil)
		}
		return nil, err
	}
	return decodeSuggestions(res.Input, req)
}

// userPayload is the untrusted user message shared by both providers.
func userPayload(req domain.SuggestionRequest) ([]byte, error) {
	return json.Marshal(map[string]any{
		"task":  "For each unit, choose one of its candidate concepts as the same learning objective, or answer no_suitable_candidate or uncertain.",
		"units": req.Units,
	})
}

// decodeSuggestions parses a concept_suggestions object and validates it
// against the request; shared by both providers.
func decodeSuggestions(raw []byte, req domain.SuggestionRequest) ([]domain.SuggestionProposal, error) {
	var payload suggestionsPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("%w: structured output was not valid JSON", domain.ErrValidation)
	}
	proposals := make([]domain.SuggestionProposal, 0, len(payload.Suggestions))
	for _, s := range payload.Suggestions {
		if s.UnitID == nil || s.Reason == nil {
			return nil, fmt.Errorf("%w: a suggestion is missing unit_id or reason", domain.ErrValidation)
		}
		proposals = append(proposals, domain.SuggestionProposal{
			UnitID: *s.UnitID, Outcome: domain.SuggestionOutcome(s.Outcome), ConceptID: s.ConceptID, Reason: *s.Reason,
		})
	}
	return domain.ValidateSuggestionProposals(req, proposals)
}
