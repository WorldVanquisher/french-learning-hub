package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The committed inventory must equal a fresh one: a new or removed route, or a
// change to the public-demo allowlist, fails here until the file is regenerated
// with `go run ./scripts/release/routeinventory -o docs/validation/R6-ROUTES.json`.
func TestCommittedInventoryIsCurrent(t *testing.T) {
	root, err := repoRoot()
	if err != nil {
		t.Fatal(err)
	}
	inv, err := Collect(root)
	if err != nil {
		t.Fatal(err)
	}
	want, err := Marshal(inv)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(root, "docs", "validation", "R6-ROUTES.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("docs/validation/R6-ROUTES.json is stale; regenerate: go run ./scripts/release/routeinventory -o docs/validation/R6-ROUTES.json")
	}
}

func TestInventoryFacts(t *testing.T) {
	root, err := repoRoot()
	if err != nil {
		t.Fatal(err)
	}
	inv, err := Collect(root)
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]Route{}
	for _, r := range inv.Routes {
		byKey[r.Method+" "+r.Path] = r
	}
	for key, want := range map[string]struct{ demo, write, public bool }{
		"GET /healthz":                            {demo: true, public: true},
		"GET /knowledge-library/concepts":         {demo: true},
		"POST /captures":                          {write: true},
		"GET /vocabulary":                         {},
		"GET /learning-history/export":            {},
		"DELETE /entries/{id}/current-extraction": {write: true},
	} {
		r, ok := byKey[key]
		if !ok {
			t.Fatalf("%s missing from the inventory", key)
		}
		if r.PublicDemoAllowed != want.demo || r.Write != want.write || r.Public != want.public {
			t.Errorf("%s: got demo=%v write=%v public=%v", key, r.PublicDemoAllowed, r.Write, r.Public)
		}
	}
	for _, r := range inv.Routes {
		if r.PublicDemoAllowed && r.Write {
			t.Errorf("%s %s: the public demo must never let a write through", r.Method, r.Path)
		}
	}
	if byKey["GET /knowledge-library/demo"].RegisteredWhen != "public_demo_mode" {
		t.Error("the demo info route is registered only in public demo mode")
	}
}

// Every excluded file must exist, so an exclusion never outlives its file.
func TestExcludedFilesExist(t *testing.T) {
	root, err := repoRoot()
	if err != nil {
		t.Fatal(err)
	}
	for name, why := range ExcludedFiles {
		if why == "" {
			t.Errorf("%s: an exclusion needs a reason", name)
		}
		if _, err := os.Stat(filepath.Join(root, "internal", "transport", "http", name)); err != nil {
			t.Errorf("excluded file %s: %v", name, err)
		}
	}
}

// The migration-gate blocked mux (R6-WB-004) is not the API: none of its
// registrations may appear, and the inventory still lists /healthz once.
func TestBlockedModeMuxIsNotInventoried(t *testing.T) {
	root, err := repoRoot()
	if err != nil {
		t.Fatal(err)
	}
	inv, err := Collect(root)
	if err != nil {
		t.Fatal(err)
	}
	health := 0
	for _, r := range inv.Routes {
		if strings.HasSuffix(r.File, "/migration_blocked.go") || strings.HasSuffix(r.File, "/workbench.go") {
			t.Errorf("%s %s listed from excluded file %s", r.Method, r.Path, r.File)
		}
		if r.Method == "GET" && r.Path == "/healthz" {
			health++
		}
	}
	if health != 1 {
		t.Errorf("GET /healthz listed %d times, want 1", health)
	}
}

// The exclusion is by file name only: a method-less pattern in any other
// transport file still fails the inventory (finding 1 of the R6 review must not
// turn into a blanket skip).
func TestMethodlessPatternOutsideExcludedFilesFails(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "internal", "transport", "http")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	src := "package http\n\nimport \"net/http\"\n\nfunc routes(mux *http.ServeMux, h http.HandlerFunc) {\n\tmux.HandleFunc(\"GET /ok\", h)\n\tmux.HandleFunc(\"/\", h)\n}\n"
	for _, name := range []string{"routes.go", "migration_blocked.go"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	_, err := Collect(root)
	if err == nil || !strings.Contains(err.Error(), "routes.go") || !strings.Contains(err.Error(), `pattern "/" has no method`) {
		t.Fatalf("want the method-less pattern in routes.go reported, got %v", err)
	}
	if err := os.Remove(filepath.Join(dir, "routes.go")); err != nil {
		t.Fatal(err)
	}
	inv, err := Collect(root)
	if err != nil || len(inv.Routes) != 0 {
		t.Fatalf("only the excluded file left: want no routes and no error, got %d routes, %v", len(inv.Routes), err)
	}
}
