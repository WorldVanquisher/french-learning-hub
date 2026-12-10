package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// listed is every file and folder of the vault with its content.
func listed(t *testing.T, dir string) string {
	t.Helper()
	var b strings.Builder
	if err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		b.WriteString(p)
		if !d.IsDir() {
			c, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			b.Write(c)
		}
		b.WriteString("\n")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// reportLines are the lines of the report: the per-file lines and the counts.
func reportLines(out string) []string {
	var lines []string
	for _, l := range strings.Split(out, "\n") {
		kind, _, ok := strings.Cut(l, "\t")
		if ok && (kind == "written" || kind == "kept" || kind == "stale" || kind == "leftover") || strings.HasSuffix(l, " leftover") {
			lines = append(lines, l)
		}
	}
	return lines
}

// records is emptyServer with a switch for one question record.
func records(t *testing.T, has *bool) *httptest.Server {
	t.Helper()
	empty := emptyServer(t, nil)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/learning-records" && *has {
			_, _ = w.Write([]byte(`{"records":[{"entry_id":8,"original_input":"flâner","original_context":"","entry_created_at":"2026-11-25T09:00:00Z","state":"unanalyzed","analysis_id":null}],"next_before_entry_id":null}`))
			return
		}
		empty.Config.Handler.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestObsidianExport_DryRunPrintsTheReportOfTheRunAndWritesNothing(t *testing.T) {
	isolate(t)
	has := true
	srv := records(t, &has)
	vault := t.TempDir()
	run := func(extra ...string) (int, string) {
		t.Helper()
		code, out, errOut := invoke(append([]string{"-vault", vault, "-url", srv.URL}, extra...)...)
		if errOut != "" {
			t.Log(errOut)
		}
		return code, out
	}
	compare := func(stage string, wants []string, extra ...string) {
		t.Helper()
		before := listed(t, vault)
		dryCode, dry := run(append([]string{"-dry-run"}, extra...)...)
		if listed(t, vault) != before {
			t.Fatalf("%s: the dry run changed the vault", stage)
		}
		code, real := run(extra...)
		if dryCode != 0 || code != 0 {
			t.Fatalf("%s: exit %d and %d\n%s\n%s", stage, dryCode, code, dry, real)
		}
		a, b := strings.Join(reportLines(dry), "\n"), strings.Join(reportLines(real), "\n")
		if a != b {
			t.Errorf("%s: the dry run reported\n%s\nthe run\n%s", stage, a, b)
		}
		for _, want := range wants {
			if !strings.Contains(b+"\n", want+"\n") {
				t.Errorf("%s: no line %q in\n%s", stage, want, b)
			}
		}
		if !strings.HasPrefix(dry, notice+"dry run: nothing is written") || !strings.Contains(dry, "dry run: nothing was written") || strings.Contains(dry, "were included") || strings.Contains(dry, "were left out") {
			t.Errorf("%s: the dry run does not say clearly that it only planned:\n%s", stage, dry)
		}
		if strings.Contains(real, "dry run") {
			t.Errorf("%s: a run speaks of a dry run:\n%s", stage, real)
		}
	}
	compare("empty vault", []string{"written\tFLH/flh-index.md\tnew note", "written\tFLH/questions/flh-question-8.md\tnew note", "5 written, 0 unchanged, 0 kept, 0 stale, 0 leftover"}, "-include-original")
	week := filepath.Join(vault, "FLH", "flh-week.md")
	b, err := os.ReadFile(week)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(week, append(b, "mine\n"...), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(vault, "FLH", ".flh-export-0123456789abcdef.tmp"), []byte("half"), 0o600); err != nil {
		t.Fatal(err)
	}
	has = false
	compare("earlier export", []string{
		"written\tFLH/flh-index.md\treplaces the note of an earlier export",
		"kept\tFLH/flh-week.md\tthe note was changed since it was exported; it was exported with original texts",
		"stale\tFLH/questions/flh-question-8.md\tfrom an earlier export; not deleted; it was exported with original texts",
		"leftover\tFLH/.flh-export-0123456789abcdef.tmp\ta partial file of an interrupted export; it may hold original texts; not deleted, delete it by hand",
	})
}

func TestObsidianExport_DryRunExitCodesAndHelp(t *testing.T) {
	isolate(t)
	srv := emptyServer(t, nil)
	vault := t.TempDir()
	for name, c := range map[string]struct {
		args []string
		want int
	}{
		"a refused server": {[]string{"-dry-run", "-vault", vault, "-url", "http://192.0.2.1:8080"}, 1},
		"a refused vault":  {[]string{"-dry-run", "-vault", vault + "/../x", "-url", srv.URL}, 1},
		"no vault":         {[]string{"-dry-run"}, 2},
		// A value written apart is not read as the flag's value: nothing runs.
		"a stray value": {[]string{"-dry-run", "false", "-vault", vault, "-url", srv.URL}, 2},
		"a misspelling": {[]string{"-dryrun", "-vault", vault, "-url", srv.URL}, 2},
	} {
		if code, out, errOut := invoke(c.args...); code != c.want {
			t.Errorf("%s: exit %d, want %d\n%s%s", name, code, c.want, out, errOut)
		}
	}
	if entries, err := os.ReadDir(vault); err != nil || len(entries) != 0 {
		t.Errorf("the vault changed: %d entries (%v)", len(entries), err)
	}
	if _, out, _ := invoke("-dry-run", "-vault", vault, "-url", "http://192.0.2.1:8080"); !strings.HasSuffix(out, dryFailed) {
		t.Errorf("a refused dry run does not end by saying so:\n%s", out)
	}
	_, _, help := invoke("-h")
	for _, want := range []string{"-dry-run", "writes nothing", "Exit status:", "\n  0 ", "\n  1 ", "\n  2 "} {
		if !strings.Contains(help, want) {
			t.Errorf("the help does not say %q:\n%s", want, help)
		}
	}
}
