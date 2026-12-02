package obsidianexport

// Write safety of the vault: folders swapped during a run, interrupted writes
// and names that differ only in letter case. Temporary directories only.

import (
	"errors"
	"os"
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
