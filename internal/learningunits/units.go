// Package learningunits is a read-only Go reader for the extraction lane's
// experimental flh_learning_units_v1 export (tools/extraction/UNITS.md §8). It
// is a contract test, not a feature: no route, service or storage uses it
// (R6-EXT-021/022).
//
// Validation mirrors flh_extraction.units.validate_units exactly, problem
// messages included (Python's str/repr formatting), so that both sides refuse
// the same documents; internal/learningunits/testdata/parity_cases.json, written
// by tools/extraction/scripts/units_go_parity.py, holds Python's verdicts.
// Unknown fields are kept out of the typed view and never rejected: the format
// is extensible and consumers ignore what they do not know.
package learningunits

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Schema is the only schema this reader accepts.
const Schema = "flh_learning_units_v1"

// idPatterns are units.ID_PATTERNS, anchored (Python's re.fullmatch).
var idPatterns = map[string]*regexp.Regexp{
	"evidence_key": regexp.MustCompile(`^ek-[0-9a-f]{12}$`),
	"unit_id":      regexp.MustCompile(`^k-[0-9a-f]{12}$`),
	"claim_key":    regexp.MustCompile(`^ck-[0-9a-f]{12}$`),
	"evidence_id":  regexp.MustCompile(`^ev-[0-9a-f]{10}$`),
	"recall_id":    regexp.MustCompile(`^r[cr]-[0-9a-f]{12}$`),
	"fingerprint":  regexp.MustCompile(`^sf-[0-9a-f]{16}$`),
	"run_key":      regexp.MustCompile(`^rk-[0-9a-f]{16}$`),
	"draft_id":     regexp.MustCompile(`^d-[0-9a-f]{12}$`),
}

// Document is the typed view of a valid export.
type Document struct {
	Schema string   `json:"schema"`
	Source Source   `json:"source"`
	Units  []Unit   `json:"units"`
	Recall []Recall `json:"recall"`
}

// Source identifies the source revision the units came from.
type Source struct {
	SourceID    string `json:"source_id"`
	Revision    int    `json:"revision"`
	Fingerprint string `json:"fingerprint"`
	RunKey      string `json:"run_key"`
	DraftID     string `json:"draft_id"`
	Subject     string `json:"subject"`
	Language    string `json:"language"`
	DataScope   string `json:"data_scope"`
}

// Unit is one claim with its evidence.
type Unit struct {
	UnitID      string     `json:"unit_id"`
	ClaimKey    string     `json:"claim_key"`
	Type        string     `json:"type"`
	Text        string     `json:"text"`
	Canonical   string     `json:"canonical"`
	State       string     `json:"state"`
	Support     string     `json:"support"`
	NeedsReview bool       `json:"needs_review"`
	Evidence    []Evidence `json:"evidence"`
}

// Evidence is one quote; Start/End are nil when the item has no span.
type Evidence struct {
	EvidenceID  string `json:"evidence_id"`
	EvidenceKey string `json:"evidence_key"`
	Field       string `json:"field"`
	Start       *int   `json:"start"`
	End         *int   `json:"end"`
	Quote       string `json:"quote"`
	Status      string `json:"status"`
	Verified    bool   `json:"verified"`
}

// Recall is one recall prompt over a unit.
type Recall struct {
	RecallID    string `json:"recall_id"`
	UnitID      string `json:"unit_id"`
	SupportedBy string `json:"supported_by"`
	Kind        string `json:"kind"`
	Prompt      string `json:"prompt"`
}

// ErrInvalid is wrapped by Parse when the export is refused.
var ErrInvalid = errors.New("invalid " + Schema + " export")

// Parse decodes and validates one export. It returns the typed document, or an
// error wrapping ErrInvalid that lists the same problems validate_units reports.
func Parse(data []byte) (*Document, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var raw any
	if err := dec.Decode(&raw); err != nil {
		return nil, fmt.Errorf("%w: not JSON", ErrInvalid)
	}
	if problems := Validate(raw); len(problems) > 0 {
		return nil, fmt.Errorf("%w: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	var doc Document
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("%w: a field has the wrong type", ErrInvalid)
	}
	return &doc, nil
}

// Validate returns validate_units' problem list for a decoded JSON value
// (decode with UseNumber so integers print as Python prints them).
func Validate(doc any) []string {
	top, ok := doc.(map[string]any)
	if !ok || top["schema"] != Schema {
		return []string{"not a " + Schema + " document"}
	}
	var out []string
	need := func(obj any, key, where string) {
		var v any
		if m, ok := obj.(map[string]any); ok {
			v = m[key]
		}
		if s, ok := v.(string); !ok || !idPatterns[key].MatchString(s) {
			out = append(out, fmt.Sprintf("%s: %s missing or malformed (%s)", where, key, pyRepr(v)))
		}
	}
	source := top["source"]
	if source == nil {
		source = map[string]any{}
	}
	for _, k := range []string{"fingerprint", "run_key", "draft_id"} {
		need(source, k, "source")
	}
	units := list(top["units"])
	for _, u := range units {
		need(u, "unit_id", "unit")
		need(u, "claim_key", "unit "+pyStr(get(u, "unit_id")))
		for _, e := range list(get(u, "evidence")) {
			need(e, "evidence_id", "unit "+pyStr(get(u, "unit_id"))+" evidence")
			if m, ok := e.(map[string]any); ok {
				if _, has := m["start"]; has {
					need(e, "evidence_key", "unit "+pyStr(get(u, "unit_id"))+" evidence "+pyStr(get(e, "evidence_id")))
				}
			}
		}
	}
	for _, r := range list(top["recall"]) {
		need(r, "recall_id", "recall")
		need(r, "unit_id", "recall "+pyStr(get(r, "recall_id")))
		need(map[string]any{"evidence_id": get(r, "supported_by")}, "evidence_id", "recall "+pyStr(get(r, "recall_id"))+" supported_by")
	}
	seen := map[string]bool{}
	repeat := false
	for _, u := range units {
		k := pyRepr(get(u, "unit_id")) // Python compares values; repr keeps 12 and "12" apart
		if seen[k] {
			repeat = true
		}
		seen[k] = true
	}
	if repeat {
		out = append(out, "unit IDs repeat")
	}
	return out
}

func get(v any, key string) any {
	if m, ok := v.(map[string]any); ok {
		return m[key]
	}
	return nil
}

func list(v any) []any {
	l, _ := v.([]any)
	return l
}

// pyStr is Python's str() for the JSON values the cases use.
func pyStr(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return pyRepr(v)
}

// pyRepr is Python's repr() for JSON scalars (strings without quotes or
// backslashes print as 'x'; others fall back to a JSON rendering).
func pyRepr(v any) string {
	switch t := v.(type) {
	case nil:
		return "None"
	case bool:
		if t {
			return "True"
		}
		return "False"
	case json.Number:
		if i, err := t.Int64(); err == nil {
			return strconv.FormatInt(i, 10)
		}
		if f, err := t.Float64(); err == nil && !math.IsInf(f, 0) {
			return strconv.FormatFloat(f, 'g', -1, 64)
		}
		return t.String()
	case string:
		if !strings.ContainsAny(t, `'\`) && !strings.ContainsFunc(t, func(r rune) bool { return r < 0x20 }) {
			return "'" + t + "'"
		}
		b, _ := json.Marshal(t)
		return string(b)
	default:
		b, _ := json.Marshal(t)
		return string(b)
	}
}
