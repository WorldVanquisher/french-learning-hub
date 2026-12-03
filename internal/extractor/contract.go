package extractor

import (
	"fmt"

	"french-learning-app/internal/config"
)

// contract is one versioned extraction instruction. Its name is part of stored
// provenance ("<provider>:<model>:<name>"), so changing an instruction means a
// new contract, never an edit of an existing one. Every contract uses the same
// output schema (outputSchema) and decoding (decodeUnits).
type contract struct {
	name        string
	instruction string
}

// schemaVersionV3 (R6-EXT-056, owner decision 3 option A, recommended default
// pending the owner's confirmation) is knowledge_extraction_v2 plus explicit
// classification rules for depuis / pendant. It is opt-in
// (EXTRACTOR_CONTRACT=knowledge_extraction_v3); v2 stays the default and
// byte-identical.
const schemaVersionV3 = "knowledge_extraction_v3"

// v3ClassificationRules is appended to the v2 instruction, so v3 = v2 + these
// rules and nothing else.
const v3ClassificationRules = `

Classification rules (knowledge_extraction_v3):
- depuis, pendant and the related duration expressions (il y a ... que, ça fait ... que) are kind grammar, never usage, vocabulary or expression: the objective is how French expresses time, which depends on the verb's tense.
- depuis: an action or state that began in the past and still continues at the reference time. With the present as reference it takes the present tense ("J'habite à Lyon depuis trois ans"); with a past reference, the imparfait ("J'habitais à Lyon depuis trois ans quand j'ai changé de travail"). depuis + a date or an event gives the starting point ("depuis 2020", "depuis mon arrivée").
- pendant: a bounded duration that is over, or planned, and does not continue up to the reference time; usually with the passé composé, the imparfait or the futur ("J'ai habité à Lyon pendant trois ans", "Je resterai à Lyon pendant une semaine").
- A question that contrasts the two (for example "depuis ou pendant ?") is ONE grammar unit whose canonical names both (for example "depuis vs pendant"), not one unit per word, unless the interaction treats each one separately.
- When depuis or pendant merely appears in the text and the interaction is about something else, extract no unit for it.`

var (
	contractV2 = contract{name: schemaVersion, instruction: developerInstruction}
	contractV3 = contract{name: schemaVersionV3, instruction: developerInstruction + v3ClassificationRules}
)

// contractFor resolves an EXTRACTOR_CONTRACT value; "" means the default (v2).
func contractFor(name string) (contract, error) {
	switch name {
	case "", config.ExtractorContractV2:
		return contractV2, nil
	case config.ExtractorContractV3:
		return contractV3, nil
	}
	return contract{}, fmt.Errorf("unknown extraction contract %q", name)
}
