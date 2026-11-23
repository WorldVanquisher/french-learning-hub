package extractor

import (
	"encoding/json"
	"errors"

	"french-learning-app/internal/domain"
	"french-learning-app/internal/llm"
)

// unitsShape and unitShape are the exact key sets of the structured output.
// Both providers decode through them, so a missing field (which encoding/json
// would zero-fill, for example confidence 0) or an extra field is rejected as
// invalid_output instead of being dropped.
var (
	unitsShape = llm.Shape{Required: []string{"units"}}
	unitShape  = llm.Shape{
		Required: []string{"kind", "canonical", "statement", "statement_zh", "example", "confidence"},
		Nullable: []string{"example"},
	}
)

// decodeUnits turns one structured-output object into validated units. It is
// shared by the OpenAI and Anthropic extractors so both apply the same
// contract and the same normalization. Unparseable output maps to a gateway
// error; parsed output that breaks the contract maps to ErrValidation (422),
// both reported as invalid_output.
func decodeUnits(provider string, data []byte) (domain.ExtractionResult, error) {
	var top struct {
		Units []json.RawMessage `json:"units"`
	}
	if err := llm.DecodeStrict(data, &top, unitsShape); err != nil {
		if errors.Is(err, llm.ErrShape) {
			return domain.ExtractionResult{}, llm.ContractViolation(provider, err.Error(), nil)
		}
		return domain.ExtractionResult{}, llm.InvalidOutput(provider, "structured output was not valid JSON")
	}

	result := domain.ExtractionResult{Units: make([]domain.ExtractedUnit, 0, len(top.Units))}
	for _, raw := range top.Units {
		var u unitPayload
		if err := llm.DecodeStrict(raw, &u, unitShape); err != nil {
			return domain.ExtractionResult{}, llm.ContractViolation(provider, "unit: "+err.Error(), nil)
		}
		// Both languages are part of the v2 contract: a blank Chinese statement
		// is invalid output, never stored as English-only.
		if u.StatementZH == nil || isBlank(*u.StatementZH) {
			return domain.ExtractionResult{}, llm.ContractViolation(provider, "statement_zh is required for every unit", nil)
		}
		unit := normalizeUnit(domain.ExtractedUnit{
			Kind:       domain.KnowledgeKind(u.Kind),
			Canonical:  u.Canonical,
			Statement:  u.Statement,
			Example:    u.Example,
			Confidence: u.Confidence,
		}, *u.StatementZH)
		result.Units = append(result.Units, unit)
	}

	// Validate here so obviously-bad model output is rejected as ErrValidation
	// rather than reaching storage. The service validates again; validation is
	// idempotent, so double validation is harmless.
	if err := result.Validate(); err != nil {
		return domain.ExtractionResult{}, llm.ContractViolation(provider, "output failed domain validation", err)
	}
	return result, nil
}
