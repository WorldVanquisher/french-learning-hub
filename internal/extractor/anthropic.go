package extractor

import (
	"context"
	"encoding/json"
	"fmt"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// unitsToolName is the one tool the Anthropic extractor offers; its input is
// the knowledge_extraction_v2 (or v3) units object.
const unitsToolName = "record_knowledge_units"

// anthropicToolInstruction is appended to the shared developer instruction.
const anthropicToolInstruction = `

Output channel:
- Return the result by calling the record_knowledge_units tool exactly once, with {"units": [...]} as its input. An empty units list is a valid input.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.Extractor backed by the Anthropic Messages API. It
// sends the same trusted instruction and untrusted interaction payload as the
// OpenAI extractor and decodes the tool input through the same strict contract
// and normalization (decodeUnits).
type Anthropic struct {
	client   *anthropic.Client
	contract contract
}

// compile-time check.
var _ domain.Extractor = (*Anthropic)(nil)

// NewAnthropic builds an Anthropic extractor from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name returns provenance in the same shape as the OpenAI extractor:
// "anthropic:<model>:knowledge_extraction_v2".
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), a.contractOrDefault().name)
}

// WithContract selects the extraction contract by name (EXTRACTOR_CONTRACT;
// "" keeps knowledge_extraction_v2).
func (a *Anthropic) WithContract(name string) (*Anthropic, error) {
	c, err := contractFor(name)
	if err != nil {
		return nil, err
	}
	a.contract = c
	return a, nil
}

func (a *Anthropic) contractOrDefault() contract {
	if a.contract.name == "" {
		return contractV2
	}
	return a.contract
}

func unitsToolSchema() map[string]any { return anthropic.StrictSchema(outputSchema()) }

// Extract sends the interaction and returns validated units (zero is valid).
func (a *Anthropic) Extract(ctx context.Context, source domain.ExtractionSource) (domain.ExtractionResult, error) {
	c := a.contractOrDefault()
	userPayload, err := json.Marshal(map[string]any{
		"entry_id":              source.EntryID,
		"original_input":        source.OriginalInput,
		"original_context":      source.OriginalContext,
		"effective_category":    source.EffectiveCategory,
		"effective_explanation": source.EffectiveExplanation,
		"resolution":            string(source.Resolution),
		"language_hint":         "French L2 knowledge extraction",
		"instructions":          "Extract durable, atomic learning objectives that actually arose from this interaction. An empty list is acceptable.",
	})
	if err != nil {
		return domain.ExtractionResult{}, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: c.name,
		System:   c.instruction + anthropicToolInstruction,
		User:     string(userPayload),
		Tool: anthropic.Tool{
			Name:        unitsToolName,
			Description: "Record the knowledge units (fr_l2_knowledge_v1) that arose from this interaction, with English and Simplified Chinese statements.",
			InputSchema: unitsToolSchema(),
		},
	})
	if err != nil {
		return domain.ExtractionResult{}, err
	}
	return decodeUnits(anthropic.Provider, res.Input)
}
