package obsidianexport

// Write safety of the vault: folders swapped during a run, interrupted writes
// and names that differ only in letter case. Temporary directories only.

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// prepare plans an export of the fake server's data into vaultDir without writing.
func prepare(t *testing.T, vaultDir string) (*vault, *plan, map[string]string) {
	t.Helper()
	_, srv := newFake(t)
	server, err := checkServer(srv.URL, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	v, err := openVault(vaultDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { v.Close() })
	data, err := fetch(server.client(""), server.base, "UTC", false)
	if err != nil {
		t.Fatal(err)
	}
	p, err := v.plan(data.names())
	if err != nil {
		t.Fatal(err)
	}
	return v, p, render(data, false, p.writable)
}

func hook(t *testing.T, f func(stage, file string)) {
	t.Helper()
	old := testHook
	testHook = f
	t.Cleanup(func() { testHook = old })
}

// swapForLink moves vaultDir/rel aside and puts a symbolic link to target there.
func swapForLink(t *testing.T, vaultDir, rel, target string) {
	t.Helper()
	p := filepath.Join(vaultDir, filepath.FromSlash(rel))
	if err := os.Rename(p, p+".moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, p); err != nil {
		t.Fatal(err)
	}
}

func mkdirs(t *testing.T, vaultDir string, rels ...string) {
	t.Helper()
	for _, rel := range rels {
		if err := os.MkdirAll(filepath.Join(vaultDir, filepath.FromSlash(rel)), 0o700); err != nil {
			t.Fatal(err)
		}
	}
}

func outsideManaged(files map[string]string) []string {
	var out []string
	for name := range files {
		if !strings.HasPrefix(name, ManagedDir) {
			out = append(out, name)
		}
	}
	return out
}

// A folder replaced by a link after the targets were checked must not lead the
// writes out of FLH/.
func TestVault_FolderSwappedForALinkAfterTheCheckIsRefused(t *testing.T) {
	for rel, target := range map[string]string{"FLH": "Notes", "FLH/questions": "../Notes"} {
		dir := t.TempDir()
		mkdirs(t, dir, "Notes/questions", "Notes/concepts", "FLH/questions", "FLH/concepts")
		v, p, notes := prepare(t, dir)
		swapForLink(t, dir, rel, target)
		_, err := v.apply(p, notes)
		if !errors.Is(err, ErrUnsafePath) {
			t.Errorf("%s: error %v, want ErrUnsafePath", rel, err)
		}
		if got := outsideManaged(tree(t, dir)); len(got) != 0 {
			t.Errorf("%s: wrote outside FLH/: %v", rel, got)
		}
	}
}

// The same swap in the middle of one note's write, after its folder was opened
// ("write") and just before the note appears ("publish"), for a new note and for
// one that is being replaced. Nothing may stay in the moved or the linked folder.
func TestVault_FolderSwappedDuringAWriteLeavesNothingBehind(t *testing.T) {
	const note = "FLH/questions/flh-question-1.md"
	for _, stage := range []string{"write", "publish"} {
		for _, existing := range []bool{false, true} {
			dir := t.TempDir()
			mkdirs(t, dir, "Notes", "FLH/questions")
			old := ""
			if existing { // an earlier export with originals, so this run replaces it
				_, srv := newFake(t)
				mustExport(t, srv.URL, dir, original)
				old = read(t, filepath.Join(dir, filepath.FromSlash(note)))
			}
			v, p, notes := prepare(t, dir)
			done := false
			hook(t, func(s, file string) {
				if s == stage && file == note && !done {
					done = true
					swapForLink(t, dir, "FLH/questions", "../Notes")
				}
			})
			_, err := v.apply(p, notes)
			name := stage + map[bool]string{false: ", new note", true: ", replaced note"}[existing]
			if !done || !errors.Is(err, ErrUnsafePath) {
				t.Errorf("%s: swapped %t, error %v, want ErrUnsafePath", name, done, err)
			}
			files := tree(t, dir)
			if got := outsideManaged(files); len(got) != 0 {
				t.Errorf("%s: wrote outside FLH/: %v", name, got)
			}
			moved, there := files["FLH/questions.moved/flh-question-1.md"]
			if there != existing || moved != old {
				t.Errorf("%s: the moved folder was left changed (note there: %t)", name, there)
			}
			for f := range files {
				if strings.HasSuffix(f, ".tmp") {
					t.Errorf("%s: temporary file left: %s", name, f)
				}
			}
		}
	}
}

// A process killed in the middle of writing a note must not leave half a note
// under the note's name. What it does leave is reported by the next run.
func TestVault_KilledMidWriteLeavesNoHalfNote(t *testing.T) {
	if base := os.Getenv("FLH_TEST_KILL_URL"); base != "" { // the child process
		testHook = func(stage, name string) {
			if stage == "half" {
				self, err := os.FindProcess(os.Getpid())
				if err == nil {
					_ = self.Kill()
				}
				select {}
			}
		}
		_, err := export(t, base, os.Getenv("FLH_TEST_KILL_VAULT"), original)
		t.Fatalf("the child survived: %v", err)
	}
	_, srv := newFake(t)
	whole := t.TempDir()
	mustExport(t, srv.URL, whole, original)
	want := tree(t, whole)
	for _, existing := range []bool{false, true} {
		dir := t.TempDir()
		if existing { // an earlier default export, which the killed run replaces
			mustExport(t, srv.URL, dir)
		}
		before := tree(t, dir)
		child := exec.Command(os.Args[0], "-test.run=^TestVault_KilledMidWriteLeavesNoHalfNote$")
		child.Env = append(os.Environ(), "FLH_TEST_KILL_URL="+srv.URL, "FLH_TEST_KILL_VAULT="+dir)
		if out, err := child.CombinedOutput(); err == nil || strings.Contains(string(out), "survived") {
			t.Fatalf("the child was not killed: %v\n%s", err, out)
		}
		var partial []string
		for name, body := range tree(t, dir) {
			switch {
			case !strings.HasSuffix(name, ".md"):
				partial = append(partial, name)
			case body != before[name] && body != want[name]:
				t.Errorf("existing %t: %s holds half a note (%d of %d bytes)", existing, name, len(body), len(want[name]))
			}
		}
		if len(partial) != 1 {
			t.Errorf("existing %t: partial files %v, want the one temporary file", existing, partial)
		}
		res := mustExport(t, srv.URL, dir, original)
		if len(res.Skipped) != 0 {
			t.Errorf("existing %t: the next run kept %+v", existing, res.Skipped)
		}
		if strings.Join(res.Leftover, ",") != strings.Join(partial, ",") {
			t.Errorf("existing %t: leftover %v, want %v", existing, res.Leftover, partial)
		}
		after := tree(t, dir)
		for name, body := range want {
			if after[name] != body {
				t.Errorf("existing %t: %s is not complete after the next run", existing, name)
			}
		}
		for _, name := range partial {
			if _, ok := after[name]; !ok {
				t.Errorf("existing %t: %s was deleted", existing, name)
			}
		}
	}
}

// A file that appears under a new note's name just before the note is published
// is not overwritten.
func TestVault_FileAppearingBeforePublishIsKept(t *testing.T) {
	dir := t.TempDir()
	v, p, notes := prepare(t, dir)
	mine := filepath.Join(dir, "FLH", "flh-week.md")
	hook(t, func(stage, file string) {
		if stage == "publish" && file == "FLH/flh-week.md" {
			write(t, mine, "mine\n")
		}
	})
	if _, err := v.apply(p, notes); err == nil {
		t.Error("no error")
	}
	if read(t, mine) != "mine\n" {
		t.Error("a file that appeared during the run was overwritten")
	}
	for name := range tree(t, dir) {
		if strings.HasSuffix(name, ".tmp") {
			t.Errorf("temporary file left: %s", name)
		}
	}
}

// Windows and the default macOS file system hold one of "flh" and "FLH". A name
// that differs from a target only in letter case is reported, and nothing is
// written beside it.
func TestVault_FolderDifferingOnlyInCaseRefusesTheRun(t *testing.T) {
	for _, there := range []string{"flh/flh-week.md", "Flh", "FLH/Questions/mine.md", "FLH/CONCEPTS"} {
		_, srv := newFake(t)
		dir := t.TempDir()
		write(t, filepath.Join(dir, filepath.FromSlash(there)), "mine\n")
		_, err := export(t, srv.URL, dir)
		if !errors.Is(err, ErrUnsafePath) || !strings.Contains(err.Error(), "letter case") {
			t.Errorf("%s: error %v, want a refusal naming the letter case", there, err)
		}
		if files := tree(t, dir); len(files) != 1 || files[there] != "mine\n" {
			t.Errorf("%s: the vault changed: %d files", there, len(files))
		}
	}
}

func TestVault_NoteDifferingOnlyInCaseIsReportedAndNotWritten(t *testing.T) {
	for name, exactToo := range map[string]bool{"variant only": false, "variant beside the exact note": true} {
		_, srv := newFake(t)
		dir := t.TempDir()
		if exactToo {
			mustExport(t, srv.URL, dir, original)
		}
		write(t, filepath.Join(dir, "FLH", "Flh-Index.md"), "mine\n")
		write(t, filepath.Join(dir, "FLH", "questions", "FLH-QUESTION-1.MD"), "mine\n")
		before := tree(t, dir)
		res := mustExport(t, srv.URL, dir)
		if got := skippedPaths(res); got != "FLH/flh-index.md,FLH/questions/flh-question-1.md" {
			t.Errorf("%s: skipped %q", name, got)
		}
		for _, s := range res.Skipped {
			if !strings.Contains(s.Reason, "letter case") || !strings.Contains(strings.ToLower(s.Reason), strings.ToLower(s.Path)) {
				t.Errorf("%s: reason %q", name, s.Reason)
			}
		}
		files := tree(t, dir)
		for _, p := range []string{"FLH/flh-index.md", "FLH/questions/flh-question-1.md", "FLH/Flh-Index.md", "FLH/questions/FLH-QUESTION-1.MD"} {
			was, existed := before[p]
			if now, exists := files[p]; exists != existed || now != was {
				t.Errorf("%s: %s was created or changed", name, p)
			}
		}
		for p, body := range files {
			if body != before[p] && (strings.Contains(body, "[[FLH/flh-index|") || strings.Contains(body, "[[FLH/questions/flh-question-1|")) {
				t.Errorf("%s: %s links to a note that was not written", name, p)
			}
		}
	}
}

// The exact note beside a case variant is not rewritten either, so what it holds
// is still said.
func TestVault_NoteSkippedForCaseStillSaysItHoldsOriginals(t *testing.T) {
	_, srv := newFake(t)
	dir := t.TempDir()
	mustExport(t, srv.URL, dir, original)
	write(t, filepath.Join(dir, "FLH", "Flh-Index.md"), "mine\n")
	res := mustExport(t, srv.URL, dir)
	if len(res.Skipped) != 1 || res.Skipped[0].Path != "FLH/flh-index.md" || !res.Skipped[0].IncludesOriginal {
		t.Fatalf("skipped %+v", res.Skipped)
	}
}
