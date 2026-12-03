package analyzer

import (
	"context"
	"encoding/json"
	"fmt"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
	"french-learning-app/internal/llm/anthropic"
)

// analysisToolName is the one tool the Anthropic analyzer offers; its input is
// the analysis result.
const analysisToolName = "record_analysis"

// anthropicToolInstruction is appended to the shared developer instruction:
// with tool use, the "JSON object matching the schema" is the tool input.
const anthropicToolInstruction = `

Output channel:
- Return the result by calling the record_analysis tool exactly once. Its input is the JSON object described above.
- Do not answer in plain text and do not call the tool more than once.`

// Anthropic is a domain.Analyzer backed by the Anthropic Messages API. It sends
// the same trusted instruction and the same untrusted entry payload as the
// OpenAI analyzer, receives the result as the input of one strict tool, and
// decodes it through the same strict contract (decodeAnalysis).
type Anthropic struct {
	client *anthropic.Client
}

// compile-time check.
var _ domain.Analyzer = (*Anthropic)(nil)

// NewAnthropic builds an Anthropic analyzer from a client configuration.
func NewAnthropic(cfg anthropic.Config) *Anthropic {
	return &Anthropic{client: anthropic.New(cfg)}
}

// Name returns provenance in the same shape as the OpenAI analyzer:
// "anthropic:<model>:fr_l2_taxonomy_v1.explanation_en_zh_v1".
func (a *Anthropic) Name() string {
	return fmt.Sprintf("%s:%s:%s", anthropic.Provider, a.client.Model(), promptVersion)
}

// analysisToolSchema is the OpenAI output schema adapted for a strict tool
// (no numeric bounds; confidence range is checked by domain validation).
func analysisToolSchema() map[string]any { return anthropic.StrictSchema(outputSchema()) }

// Analyze sends the entry and returns the validated result. Provider failures
// are classified *llm.ProviderError values; output that breaks the contract is
// a wrapped domain.ErrValidation (invalid_output). Nothing is stored here and
// there is no fallback.
func (a *Anthropic) Analyze(ctx context.Context, entry *domain.Entry) (domain.AnalysisResult, error) {
	userPayload, err := json.Marshal(map[string]any{
		"entry_id":         entry.ID,
		"entry_content":    entry.OriginalInput,
		"original_context": entry.OriginalContext,
		"language_hint":    "French L2 analysis",
		"instructions":     "Classify the pedagogical focus of this learner entry.",
	})
	if err != nil {
		return domain.AnalysisResult{}, llm.Fail(anthropic.Provider, llm.ReasonUnavailable, 0, "encode user payload")
	}
	res, err := a.client.CallTool(ctx, anthropic.Request{
		Contract: promptVersion,
		System:   developerInstruction + anthropicToolInstruction,
		User:     string(userPayload),
		Tool: anthropic.Tool{
			Name:        analysisToolName,
			Description: "Record the classification of the learner entry (fr_l2_taxonomy_v1, English and Simplified Chinese explanation).",
			InputSchema: analysisToolSchema(),
		},
	})
	if err != nil {
		return domain.AnalysisResult{}, err
	}
	return decodeAnalysis(anthropic.Provider, res.Input)
}
