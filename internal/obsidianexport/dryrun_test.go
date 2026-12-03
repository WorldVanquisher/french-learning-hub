package obsidianexport

// FLH-159 -dry-run: the same refusals, reads and decisions as a run that
// writes, and nothing written. Fake servers and temporary directories only.

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func dryRun(o *Options) { o.DryRun = true }

// snapshot describes the vault and everything in it: path, type and mode, size,
// content checksum or link target, and modification time. Links are not
// followed. It first sets every time into the past, so that anything created,
// rewritten or removed afterwards shows even on a coarse clock.
func snapshot(t *testing.T, dir string) []string {
	t.Helper()
	var paths []string
	if err := filepath.WalkDir(dir, func(p string, _ fs.DirEntry, err error) error {
		paths = append(paths, p)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	past := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, p := range slices.Backward(paths) { // a folder after what is in it
		info, err := os.Lstat(p)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode()&fs.ModeSymlink == 0 {
			if err := os.Chtimes(p, past, past); err != nil {
				t.Fatal(err)
			}
		}
	}
	return describe(t, dir)
}

// describe is snapshot without touching the times.
func describe(t *testing.T, dir string) []string {
	t.Helper()
	var out []string
	if err := filepath.WalkDir(dir, func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := os.Lstat(p)
		if err != nil {
			return err
		}
		content := ""
		switch {
		case info.Mode()&fs.ModeSymlink != 0:
			if content, err = os.Readlink(p); err != nil {
				return err
			}
		case info.Mode().IsRegular():
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			content = fmt.Sprintf("%x", sha256.Sum256(b))
		}
		rel, _ := filepath.Rel(dir, p)
		out = append(out, fmt.Sprintf("%s %s %d %s %d", filepath.ToSlash(rel), info.Mode(), info.Size(), content, info.ModTime().UnixNano()))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

// noWrites fails the test if any step of writing a note is reached.
func noWrites(t *testing.T) (restore func()) {
	t.Helper()
	old := testHook
	testHook = func(stage, file string) {
		if stage != "open" {
			t.Errorf("a dry run reached the %q step of writing %s", stage, file)
		}
	}
	t.Cleanup(func() { testHook = old })
	return func() { testHook = old }
}

// previous is a vault holding an earlier export, after which the server gained a
// record and a Concept lost its support, and a killed run left a partial file.
func previous(t *testing.T, f *fakeFLH, url, dir string) {
	t.Helper()
	mustExport(t, url, dir, original)
	f.mu.Lock()
	defer f.mu.Unlock()
	const page = "/learning-records?before_entry_id=3&limit=200"
	f.responses["/knowledge-library/concepts/5"] = strings.Replace(f.responses["/knowledge-library/concepts/5"], `[{"unit_id":51,"entry_id":1}]`, `[]`, 1)
	f.responses[page] = strings.Replace(f.responses[page], `{"records":[`, `{"records":[{"entry_id":5,"original_input":"nouveau","original_context":"","entry_created_at":"2026-11-25T09:00:00Z","state":"unanalyzed","analysis_id":null},`, 1)
	write(t, filepath.Join(dir, "FLH", ".flh-export-0123456789abcdef.tmp"), "---\nhalf")
}

func TestDryRun_WritesNothingAndPlansWhatTheRunThenDoes(t *testing.T) {
	for name, c := range map[string]struct {
		setup func(t *testing.T, f *fakeFLH, url, dir string)
		mod   []func(*Options)
		check func(t *testing.T, r Result)
	}{
		"an empty vault": {
			setup: func(*testing.T, *fakeFLH, string, string) {},
			check: func(t *testing.T, r Result) {
				if len(r.Written) != len(wantFiles) || len(r.Replaced)+len(r.Unchanged)+len(r.Skipped)+len(r.Stale)+len(r.Leftover) != 0 {
					t.Errorf("plan %+v", r)
				}
			},
		},
		"an earlier export": {
			setup: previous,
			check: func(t *testing.T, r Result) {
				if !slices.Contains(r.Written, "FLH/questions/flh-question-5.md") || slices.Contains(r.Replaced, "FLH/questions/flh-question-5.md") {
					t.Errorf("the new record: written %v, replaced %v", r.Written, r.Replaced)
				}
				if !slices.Contains(r.Replaced, "FLH/questions/flh-question-1.md") || len(r.Written) != len(r.Replaced)+1 {
					t.Errorf("written %v, replaced %v", r.Written, r.Replaced)
				}
				if len(r.Stale) != 1 || r.Stale[0].Path != "FLH/concepts/flh-concept-5.md" || !r.Stale[0].IncludesOriginal {
					t.Errorf("stale %+v", r.Stale)
				}
				if len(r.Leftover) != 1 {
					t.Errorf("leftover %v", r.Leftover)
				}
			},
		},
		"the same export again": {
			setup: func(t *testing.T, _ *fakeFLH, url, dir string) { mustExport(t, url, dir, original) },
			mod:   []func(*Options){original},
			check: func(t *testing.T, r Result) {
				if len(r.Written) != 0 || len(r.Unchanged) != len(wantFiles) {
					t.Errorf("plan %+v", r)
				}
			},
		},
		"notes changed by hand": {
			setup: func(t *testing.T, _ *fakeFLH, url, dir string) {
				mustExport(t, url, dir, original)
				p := filepath.Join(dir, "FLH", "flh-week.md")
				write(t, p, read(t, p)+"my annotation\n")
				write(t, filepath.Join(dir, "FLH", "questions", "flh-question-1.md"), "my own note\n")
			},
			check: func(t *testing.T, r Result) {
				if got := skippedPaths(r); got != "FLH/flh-week.md,FLH/questions/flh-question-1.md" {
					t.Errorf("kept %q", got)
				}
			},
		},
		"a note differing only in letter case": {
			setup: func(t *testing.T, _ *fakeFLH, _, dir string) {
				write(t, filepath.Join(dir, "FLH", "Flh-Index.md"), "mine\n")
			},
			check: func(t *testing.T, r Result) {
				if got := skippedPaths(r); got != "FLH/flh-index.md" {
					t.Errorf("kept %q", got)
				}
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			f, srv := newFake(t)
			dir := t.TempDir()
			c.setup(t, f, srv.URL, dir)
			before := snapshot(t, dir)
			restore := noWrites(t)
			plan := mustExport(t, srv.URL, dir, append(c.mod, dryRun)...)
			restore()
			if after := describe(t, dir); !slices.Equal(after, before) {
				t.Errorf("the dry run changed the vault:\n%s\n---- was ----\n%s", strings.Join(after, "\n"), strings.Join(before, "\n"))
			}
			c.check(t, plan)
			real := mustExport(t, srv.URL, dir, c.mod...)
			if !reflect.DeepEqual(plan, real) {
				t.Errorf("planned and done differ:\n%+v\n%+v", plan, real)
			}
		})
	}
}

// A folder that differs only in letter case stops a dry run as it stops a run,
// with the same words.
func TestDryRun_RefusesAFolderDifferingOnlyInCaseLikeARun(t *testing.T) {
	for _, there := range []string{"flh/flh-week.md", "FLH/Questions/mine.md"} {
		_, srv := newFake(t)
		dir := t.TempDir()
		write(t, filepath.Join(dir, filepath.FromSlash(there)), "mine\n")
		before := snapshot(t, dir)
		_, dry := export(t, srv.URL, dir, dryRun)
		if after := describe(t, dir); !slices.Equal(after, before) {
			t.Errorf("%s: the dry run changed the vault: %v", there, after)
		}
		_, real := export(t, srv.URL, dir)
		if !errors.Is(dry, ErrUnsafePath) || real == nil || dry.Error() != real.Error() {
			t.Errorf("%s: dry run %v, run %v", there, dry, real)
		}
	}
}

// The refusals of a run hold for a dry run, and as early: the server and the
// vault path before any request, a link further down before anything is done.
func TestDryRun_KeepsTheRefusals(t *testing.T) {
	f, srv := newFake(t)
	port, err := strconv.Atoi(srv.URL[strings.LastIndex(srv.URL, ":")+1:])
	if err != nil {
		t.Fatal(err)
	}
	// The server is refused before the vault is looked at: it does not exist.
	absent := filepath.Join(t.TempDir(), "absent")
	for name, c := range map[string]struct {
		base string
		o    Options
	}{
		"invited port range": {"http://127.0.0.1:18201", Options{}},
		"an invite root":     {srv.URL, Options{InviteRoots: []string{inviteRoot(t, "ami", meta(port, "ami.example.org"))}}},
		"not loopback":       {"http://192.0.2.1:8080", Options{}},
		"token over http":    {"http://192.0.2.1:8080", Options{AllowRemote: true}},
	} {
		c.o.Vault, c.o.DryRun = absent, true
		if _, err := Run(c.base, testToken, c.o); !errors.Is(err, ErrRefusedServer) {
			t.Errorf("%s: %v, want ErrRefusedServer", name, err)
		}
	}
	// Without a token, so that the token-over-http refusal cannot stand in for
	// the loopback one. The vault is absent: nothing is dialed if it is gone.
	if _, err := Run("http://192.0.2.1:8080", "", Options{Vault: absent, DryRun: true}); !errors.Is(err, ErrRefusedServer) {
		t.Errorf("not loopback, no token: %v, want ErrRefusedServer", err)
	}
	outside, base := t.TempDir(), t.TempDir()
	mkdirs(t, base, "v", "linked-FLH")
	link := func(target, at string) {
		t.Helper()
		if err := os.Symlink(target, at); err != nil {
			t.Fatal(err)
		}
	}
	link(outside, filepath.Join(base, "link"))
	link(outside, filepath.Join(base, "linked-FLH", "FLH"))
	for name, vault := range map[string]string{"dot-dot": base + "/v/../v", "vault is a link": filepath.Join(base, "link"), "FLH is a link": filepath.Join(base, "linked-FLH"), "missing": absent} {
		if _, err := export(t, srv.URL, vault, dryRun); !errors.Is(err, ErrUnsafePath) {
			t.Errorf("%s: %v, want ErrUnsafePath", name, err)
		}
	}
	if len(f.requests) != 0 {
		t.Fatalf("a refused dry run asked the server: %v", f.requests)
	}
	for _, rel := range []string{"FLH/questions", "FLH/concepts", "FLH/flh-week.md"} {
		dir := t.TempDir()
		p := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		link(outside, p)
		before := snapshot(t, dir)
		if _, err := export(t, srv.URL, dir, dryRun); !errors.Is(err, ErrUnsafePath) {
			t.Errorf("%s: %v, want ErrUnsafePath", rel, err)
		}
		if after := describe(t, dir); !slices.Equal(after, before) {
			t.Errorf("%s: the vault changed: %v", rel, after)
		}
	}
	if got := tree(t, outside); len(got) != 0 {
		t.Errorf("wrote outside the vault: %v", got)
	}
}

func TestDryRun_ReadsWithGetOnlyAndAFailedReadWritesNothing(t *testing.T) {
	f, srv := newFake(t)
	dir := t.TempDir()
	mustExport(t, srv.URL, dir, dryRun)
	asked := slices.Clone(f.requests)
	f.requests = nil
	mustExport(t, srv.URL, dir)
	if len(asked) == 0 || !slices.Equal(asked, f.requests) {
		t.Errorf("a dry run asked %v, a run %v", asked, f.requests)
	}
	for _, r := range asked {
		if !strings.HasPrefix(r, "GET ") {
			t.Errorf("request %s", r)
		}
	}
	delete(f.responses, "/learning-week?zone=UTC")
	empty := t.TempDir()
	before := snapshot(t, empty)
	if _, err := export(t, srv.URL, empty, dryRun); err == nil {
		t.Error("no error")
	}
	if after := describe(t, empty); !slices.Equal(after, before) {
		t.Errorf("the vault changed: %v", after)
	}
}
