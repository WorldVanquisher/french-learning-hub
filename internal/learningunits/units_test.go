package learningunits

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type parityFile struct {
	Schema   string `json:"schema"`
	Fixtures []struct {
		Path     string   `json:"path"`
		SHA256   string   `json:"sha256"`
		Problems []string `json:"problems"`
	} `json:"fixtures"`
	Cases []struct {
		Name     string          `json:"name"`
		Doc      json.RawMessage `json:"doc"`
		Problems []string        `json:"problems"`
	} `json:"cases"`
}

func loadParity(t *testing.T) parityFile {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "parity_cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var p parityFile
	if err := json.Unmarshal(b, &p); err != nil || p.Schema != "flh_learning_units_go_parity_v1" {
		t.Fatalf("parity file: %v %q", err, p.Schema)
	}
	return p
}

func decode(t *testing.T, b []byte) any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// Every units fixture in tools/extraction reads in Go as it does in Python, and
// the file still has the content Python judged (a stale parity file fails here
// and in `units_go_parity.py --check`).
func TestFixturesMatchPython(t *testing.T) {
	p := loadParity(t)
	if len(p.Fixtures) < 10 {
		t.Fatalf("only %d fixtures in the parity file", len(p.Fixtures))
	}
	for _, f := range p.Fixtures {
		t.Run(f.Path, func(t *testing.T) {
			b, err := os.ReadFile(filepath.Join("..", "..", filepath.FromSlash(f.Path)))
			if err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256(b)
			if hex.EncodeToString(sum[:]) != f.SHA256 {
				t.Fatalf("fixture changed since the parity file was written; run tools/extraction/scripts/units_go_parity.py --write")
			}
			got := Validate(decode(t, b))
			if !reflect.DeepEqual(nz(got), nz(f.Problems)) {
				t.Fatalf("Go %q, Python %q", got, f.Problems)
			}
			doc, err := Parse(b)
			if len(f.Problems) == 0 && (err != nil || doc.Schema != Schema || len(doc.Units) == 0 || doc.Source.Fingerprint == "") {
				t.Fatalf("Parse: %v %+v", err, doc)
			}
		})
	}
}

// Mutations of one fixture: the exact problem list, message for message.
func TestMutationsMatchPython(t *testing.T) {
	for _, c := range loadParity(t).Cases {
		t.Run(c.Name, func(t *testing.T) {
			got := Validate(decode(t, c.Doc))
			if !reflect.DeepEqual(nz(got), nz(c.Problems)) {
				t.Fatalf("Go %q\nPython %q", got, c.Problems)
			}
			_, err := Parse(c.Doc)
			if (err == nil) != (len(c.Problems) == 0) || (err != nil && !errors.Is(err, ErrInvalid)) {
				t.Fatalf("Parse err = %v, problems %q", err, c.Problems)
			}
		})
	}
}

func TestParseTypedViewAndUnknownFields(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "tools", "extraction", "fixtures", "xsubject_v1", "expected", "chemistry", "units.json"))
	if err != nil {
		t.Fatal(err)
	}
	doc, err := Parse(b)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Source.Subject == "" || doc.Source.RunKey == "" || doc.Units[0].UnitID == "" || doc.Units[0].Evidence[0].Quote == "" {
		t.Fatalf("typed view incomplete: %+v", doc.Source)
	}
	if len(doc.Recall) == 0 || doc.Recall[0].SupportedBy == "" {
		t.Fatalf("recall: %+v", doc.Recall)
	}
	// An extra top-level field is ignored, as the format is extensible.
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	m["x-future"] = map[string]any{"a": 1}
	b2, _ := json.Marshal(m)
	if _, err := Parse(b2); err != nil {
		t.Fatalf("unknown field refused: %v", err)
	}
	if _, err := Parse([]byte("not json")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("not JSON: %v", err)
	}
}

func nz(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// TestPyReprMatchesPythonForTheValuesItClaims pins pyRepr/pyStr to what
// Python 3 prints for the same JSON value (repr(json.loads(x)) / str(...)),
// for the shapes the doc comment promises. Known gaps are listed in the
// handoff, not asserted here.
func TestPyReprMatchesPythonForTheValuesItClaims(t *testing.T) {
	for _, tc := range []struct {
		name      string
		in        any
		repr, str string
	}{
		{"null", nil, "None", "None"},
		{"true", true, "True", "True"},
		{"false", false, "False", "False"},
		{"int", json.Number("12"), "12", "12"},
		{"negative int", json.Number("-3"), "-3", "-3"},
		{"fraction", json.Number("1.5"), "1.5", "1.5"},
		{"large exponent", json.Number("1e20"), "1e+20", "1e+20"},
		{"plain string", "k-1", "'k-1'", "k-1"},
		{"empty string", "", "''", ""},
		{"double quotes stay in single quotes", `say "hi"`, `'say "hi"'`, `say "hi"`},
		{"apostrophe switches to double quotes", "it's", `"it's"`, "it's"},
		{"list", []any{json.Number("1")}, "[1]", "[1]"},
	} {
		if got := pyRepr(tc.in); got != tc.repr {
			t.Errorf("%s: pyRepr = %s, want %s", tc.name, got, tc.repr)
		}
		if got := pyStr(tc.in); got != tc.str {
			t.Errorf("%s: pyStr = %s, want %s", tc.name, got, tc.str)
		}
	}
	// repr keeps a number and the same digits as a string apart: duplicate
	// unit IDs are found by value, as Python's set would.
	if pyRepr(json.Number("12")) == pyRepr("12") {
		t.Fatal("pyRepr(12) and pyRepr(\"12\") must differ")
	}
}
