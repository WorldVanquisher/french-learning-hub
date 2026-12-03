package main

// R6-EXT-028: a smoke test of the built binary, as comparison_pipeline.sh uses it:
// `go build`, then render → validate → expected on a small JSONL file, checking
// exit codes, one output line per input line, the production provenance and the
// refusal of a malformed input line. No provider, network or database, and no
// output on the terminal: the offline extractor logs no per-row usage line.

import (
	"bufio"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func buildBinary(t *testing.T) string {
	t.Helper()
	if testing.Short() {
		t.Skip("builds the binary; skipped with -short")
	}
	goBin := filepath.Join(runtime.GOROOT(), "bin", "go")
	if _, err := os.Stat(goBin); err != nil {
		t.Skipf("no go tool at %s", goBin)
	}
	out := filepath.Join(t.TempDir(), "extraction-render")
	cmd := exec.Command(goBin, "build", "-o", out, ".")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, b)
	}
	return out
}

func writeLines(t *testing.T, path string, lines ...string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readJSONL(t *testing.T, path string) []map[string]any {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []map[string]any
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var m map[string]any
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			t.Fatalf("output line is not JSON: %v", err)
		}
		out = append(out, m)
	}
	return out
}

func TestSmokeBuiltBinary(t *testing.T) {
	bin := buildBinary(t)
	dir := t.TempDir()
	in, _ := json.Marshal(sample())
	unit := `{"kind":"vocabulary","canonical":"flaque — meaning","statement":"\"flaque\" means a puddle.","statement_zh":"单词 \"flaque \" 的意思是水坑。","example":null,"confidence":0.9}`
	expected := `{"units":[` + unit + `]}`

	run := func(args ...string) (string, error) {
		b, err := exec.Command(bin, args...).CombinedOutput()
		return string(b), err
	}

	// render: one rendered request per candidate, production provenance.
	cands := filepath.Join(dir, "candidates.jsonl")
	writeLines(t, cands, `{"id":"c1","input":`+string(in)+`,"expected":`+expected+`}`, `{"id":"c2","input":`+string(in)+`,"expected":{"units":[]}}`)
	prompts := filepath.Join(dir, "prompts.jsonl")
	if out, err := run("render", "-in", cands, "-out", prompts); err != nil || out != "" {
		t.Fatalf("render: %v %s", err, out)
	}
	rendered := readJSONL(t, prompts)
	if len(rendered) != 2 || rendered[0]["id"] != "c1" || rendered[0]["extractor_provenance"] != "openai:offline-render:knowledge_extraction_v2" {
		t.Fatalf("render output = %v", rendered)
	}

	// validate: valid, strict refusal of an extra key, unparseable; normalization applies.
	outs := filepath.Join(dir, "outputs.jsonl")
	writeLines(t, outs,
		`{"id":"v1","input":`+string(in)+`,"output_text":`+jsonString(expected)+`}`,
		`{"id":"v2","input":`+string(in)+`,"output_text":`+jsonString(`{"units":[],"note":"x"}`)+`}`,
		`{"id":"v3","input":`+string(in)+`,"output_text":"Voici les unités"}`)
	results := filepath.Join(dir, "results.jsonl")
	if out, err := run("validate", "-in", outs, "-out", results); err != nil || out != "" {
		t.Fatalf("validate: %v %s", err, out)
	}
	r := readJSONL(t, results)
	if len(r) != 3 || r[0]["valid"] != true || r[1]["valid"] != false || r[1]["error_class"] != "invalid_output" ||
		r[2]["valid"] != false || r[2]["error_class"] != "unparseable_output" {
		t.Fatalf("validate results = %v", r)
	}
	u0 := r[0]["units"].([]any)[0].(map[string]any)
	if u0["canonical"] != "flaque" || u0["statement_zh"] != `单词 "flaque" 的意思是水坑。` {
		t.Fatalf("normalization not applied by the production path: %v", u0)
	}

	// expected: the candidates' own outputs through the same validator.
	exp := filepath.Join(dir, "expected.jsonl")
	if out, err := run("expected", "-in", cands, "-out", exp); err != nil || out != "" {
		t.Fatalf("expected: %v %s", err, out)
	}
	if e := readJSONL(t, exp); len(e) != 2 || e[0]["valid"] != true || e[1]["valid"] != true {
		t.Fatalf("expected results = %v", e)
	}

	// A malformed input line stops the tool with a non-zero exit (an invalid output does not).
	bad := filepath.Join(dir, "bad.jsonl")
	writeLines(t, bad, `{"id":"b1","input":`)
	if out, err := run("validate", "-in", bad, "-out", filepath.Join(dir, "bad-out.jsonl")); err == nil {
		t.Fatalf("a malformed line must fail: %s", out)
	}
	// No subcommand: usage, exit 2.
	if _, err := run(); err == nil {
		t.Fatal("no subcommand must fail")
	} else if ee, ok := err.(*exec.ExitError); !ok || ee.ExitCode() != 2 {
		t.Fatalf("exit = %v, want 2", err)
	}
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
