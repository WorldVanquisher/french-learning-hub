package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const token = "SENTINEL-CLI-TOKEN-0123456789abcdef012345"

// emptyServer answers every route the command reads with no data.
func emptyServer(t *testing.T, auth *[]string) *httptest.Server {
	t.Helper()
	bodies := map[string]string{
		"/learning-records":       `{"records":[],"next_before_entry_id":null}`,
		"/concepts":               `{"concepts":[]}`,
		"/mistake-notebook/items": `{"items":[]}`,
		"/vocabulary":             `{"schema_version":"vocabulary_v1","items":[]}`,
		"/learning-week":          `{"schema_version":"learning_week_v1","zone":"UTC","from":"2026-11-26","to":"2026-12-02","days":[],"totals":{},"corrections":[],"sources":{}}`,
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if auth != nil {
			*auth = append(*auth, r.Header.Get("Authorization"))
		}
		body, ok := bodies[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func isolate(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	for k, v := range map[string]string{"HOME": home, "FRENCH_HUB_URL": "", "FRENCH_HUB_TOKEN_FILE": "", "FLH_INVITE_ROOT": ""} {
		t.Setenv(k, v)
	}
	return home
}

func invoke(args ...string) (int, string, string) {
	var out, errOut bytes.Buffer
	code := run(args, &out, &errOut)
	return code, out.String(), errOut.String()
}

func TestObsidianExport_SaysTheVaultLeavesThisMachineFirst(t *testing.T) {
	isolate(t)
	srv := emptyServer(t, nil)
	for name, args := range map[string][]string{
		"success": {"-vault", t.TempDir(), "-url", srv.URL},
		"refusal": {"-vault", t.TempDir(), "-url", "http://192.0.2.1:8080"},
	} {
		_, out, _ := invoke(args...)
		if !strings.HasPrefix(out, notice) || !strings.Contains(notice, "Syncthing") || !strings.Contains(notice, "NAS") {
			t.Errorf("%s: output does not start with the notice:\n%s", name, out)
		}
	}
}

func TestObsidianExport_WritesAndReportsWithTheTokenFile(t *testing.T) {
	isolate(t)
	var auth []string
	srv := emptyServer(t, &auth)
	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte(token+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FRENCH_HUB_TOKEN_FILE", tokenFile)
	t.Setenv("FRENCH_HUB_URL", srv.URL)
	vault := t.TempDir()
	if err := os.MkdirAll(filepath.Join(vault, "FLH"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(vault, "FLH", "flh-week.md"), []byte("mine\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, out, errOut := invoke("--vault", vault, "--include-original")
	if code != 0 || len(auth) == 0 || auth[0] != "Bearer "+token {
		t.Fatalf("exit %d auth %v\n%s%s", code, auth, out, errOut)
	}
	if !strings.Contains(out, "written\tFLH/flh-index.md") || !strings.Contains(out, "kept\tFLH/flh-week.md") {
		t.Fatalf("report:\n%s", out)
	}
	if strings.Contains(out+errOut, token) || strings.Contains(out+errOut, tokenFile) {
		t.Fatal("the output names the token")
	}
}

func TestObsidianExport_RefusesAnInstanceUnderTheDefaultInviteRoot(t *testing.T) {
	home := isolate(t)
	var auth []string
	srv := emptyServer(t, &auth)
	port := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	meta := `{"format":"flh-invite-instance/v1","port":` + port + `,"host":"ami.example.org"}`
	for name, setup := range map[string]func(root string) []string{
		"default root":    func(string) []string { return nil },
		"FLH_INVITE_ROOT": func(root string) []string { t.Setenv("FLH_INVITE_ROOT", root); return nil },
		"-invite-root":    func(root string) []string { return []string{"-invite-root", root} },
	} {
		root := t.TempDir()
		if name == "default root" {
			root = filepath.Join(home, "flh-invite")
		}
		if err := os.MkdirAll(filepath.Join(root, "ami"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "ami", "instance.json"), []byte(meta), 0o600); err != nil {
			t.Fatal(err)
		}
		extra := setup(root)
		code, _, errOut := invoke(append([]string{"-vault", t.TempDir(), "-url", srv.URL}, extra...)...)
		if code != 1 || !strings.Contains(errOut, "invited instance") {
			t.Errorf("%s: exit %d %s", name, code, errOut)
		}
		t.Setenv("FLH_INVITE_ROOT", "")
		if err := os.RemoveAll(root); err != nil {
			t.Fatal(err)
		}
	}
	if len(auth) != 0 {
		t.Fatalf("a refused server was asked %d times", len(auth))
	}
	// A named root that does not exist is a mistake, not a pass.
	if code, _, _ := invoke("-vault", t.TempDir(), "-url", srv.URL, "-invite-root", filepath.Join(home, "absent")); code != 1 {
		t.Errorf("missing -invite-root: exit %d", code)
	}
}

func TestObsidianExport_UsageErrors(t *testing.T) {
	isolate(t)
	for name, args := range map[string][]string{"no vault": {}, "unknown flag": {"-nope"}, "stray argument": {"-vault", t.TempDir(), "extra"}} {
		if code, _, _ := invoke(args...); code != 2 {
			t.Errorf("%s: exit %d", name, code)
		}
	}
}

// A partial file left by a killed run is named in the output and kept.
func TestObsidianExport_ReportsLeftoverPartialFiles(t *testing.T) {
	isolate(t)
	srv := emptyServer(t, nil)
	vault := t.TempDir()
	partial := filepath.Join(vault, "FLH", ".flh-export-0123456789abcdef.tmp")
	if err := os.MkdirAll(filepath.Dir(partial), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(partial, []byte("---\nhalf"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, out, errOut := invoke("-vault", vault, "-url", srv.URL)
	if code != 0 || !strings.Contains(out, "leftover\tFLH/.flh-export-0123456789abcdef.tmp\t") || !strings.Contains(out, "1 leftover") {
		t.Fatalf("exit %d\n%s%s", code, out, errOut)
	}
	if _, err := os.Stat(partial); err != nil {
		t.Fatal("the partial file was deleted")
	}
}

// A kept note that was exported with original texts still holds them; the output
// says so, however the note was changed.
func TestObsidianExport_SaysWhenAKeptNoteHoldsOriginals(t *testing.T) {
	isolate(t)
	srv := emptyServer(t, nil)
	vault := t.TempDir()
	if code, out, errOut := invoke("-vault", vault, "-url", srv.URL, "-include-original"); code != 0 {
		t.Fatalf("exit %d\n%s%s", code, out, errOut)
	}
	change := func(name string, f func(string) string) {
		t.Helper()
		p := filepath.Join(vault, "FLH", name)
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(f(string(b))), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	change("flh-mistakes.md", func(s string) string { return s + "my annotation\n" })
	change("flh-week.md", func(s string) string { return strings.ReplaceAll(s, "\n", "\r\n") })
	change("flh-vocabulary.md", func(string) string { return "my own note\n" })
	code, out, errOut := invoke("-vault", vault, "-url", srv.URL)
	if code != 0 {
		t.Fatalf("exit %d\n%s%s", code, out, errOut)
	}
	lines := map[string]string{}
	for _, l := range strings.Split(out, "\n") {
		if kind, rest, ok := strings.Cut(l, "\t"); ok && kind == "kept" {
			path, reason, _ := strings.Cut(rest, "\t")
			lines[path] = reason
		}
	}
	for path, holds := range map[string]bool{"FLH/flh-mistakes.md": true, "FLH/flh-week.md": true, "FLH/flh-vocabulary.md": false} {
		reason, kept := lines[path]
		if !kept || strings.Contains(reason, "exported with original texts") != holds {
			t.Errorf("%s: kept %t, reason %q, want a remark on originals: %t", path, kept, reason, holds)
		}
	}
	// A note of a default export carries no such remark.
	change("flh-index.md", func(s string) string { return s + "x\n" })
	_, out, _ = invoke("-vault", vault, "-url", srv.URL)
	for _, l := range strings.Split(out, "\n") {
		if strings.HasPrefix(l, "kept\tFLH/flh-index.md\t") && strings.Contains(l, "original texts") {
			t.Errorf("a default export is said to hold originals: %s", l)
		}
	}
}
