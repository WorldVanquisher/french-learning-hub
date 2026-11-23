package llm

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

// Shape lists the keys a structured-output JSON object must have. Every key in
// Required must be present; Nullable keys may be JSON null, the others may
// not. Any key not in Required is an error.
type Shape struct {
	Required []string
	Nullable []string
}

// ErrShape is returned (wrapped) by DecodeStrict when the object's keys do not
// match the shape. Messages count keys but never echo key names or values,
// which are model output.
var ErrShape = errors.New("structured output does not match the contract")

// DecodeStrict decodes one JSON object into dst and rejects it when it has an
// unexpected key, lacks a required key, has null where null is not allowed, or
// carries trailing data. The encoding/json default (silently dropping unknown
// keys and zero-filling missing ones) is exactly what this guards against: a
// missing confidence would otherwise become 0.
//
// A syntax error is reported as a plain error (the caller decides whether that
// is unusable output); shape problems wrap ErrShape.
func DecodeStrict(data []byte, dst any, s Shape) error {
	var obj map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(data))
	if err := dec.Decode(&obj); err != nil {
		return fmt.Errorf("structured output is not a JSON object")
	}
	if dec.More() {
		return fmt.Errorf("structured output has trailing data")
	}
	if obj == nil {
		return fmt.Errorf("%w: expected an object", ErrShape)
	}
	required := map[string]bool{}
	for _, k := range s.Required {
		required[k] = true
	}
	nullable := map[string]bool{}
	for _, k := range s.Nullable {
		nullable[k] = true
	}
	extra := 0
	for k := range obj {
		if !required[k] {
			extra++
		}
	}
	if extra > 0 {
		return fmt.Errorf("%w: %d unexpected field(s)", ErrShape, extra)
	}
	var missing, null []string
	for _, k := range s.Required {
		raw, ok := obj[k]
		switch {
		case !ok:
			missing = append(missing, k)
		case !nullable[k] && bytes.Equal(bytes.TrimSpace(raw), []byte("null")):
			null = append(null, k)
		}
	}
	// Required key names are ours (the contract), so naming them is safe.
	if len(missing) > 0 {
		sort.Strings(missing)
		return fmt.Errorf("%w: missing field(s) %v", ErrShape, missing)
	}
	if len(null) > 0 {
		sort.Strings(null)
		return fmt.Errorf("%w: null not allowed for %v", ErrShape, null)
	}
	strict := json.NewDecoder(bytes.NewReader(data))
	strict.DisallowUnknownFields()
	if err := strict.Decode(dst); err != nil {
		return fmt.Errorf("%w: a field has the wrong type", ErrShape)
	}
	return nil
}
