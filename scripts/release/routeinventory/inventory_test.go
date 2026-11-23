package main

import (
	"bytes"
	"os"
	"path/filepath"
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
