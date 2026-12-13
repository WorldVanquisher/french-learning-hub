package sqlite

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The path goes into a "file:" URI, where '?', '#' and a %XX escape change
// which file SQLite opens. Open must refuse such a path rather than write the
// learner's records to a file other than the one named by DB_PATH.
func TestOpenRefusesPathsThatAreNotTheFileNamed(t *testing.T) {
	for _, name := range []string{"a#b.db", "a?b.db", "a%41b.db"} {
		dir := t.TempDir()
		p := filepath.Join(dir, name)
		db, err := Open(p)
		if err == nil {
			db.Close()
			ents, _ := os.ReadDir(dir)
			var got []string
			for _, e := range ents {
				got = append(got, e.Name())
			}
			t.Errorf("Open(%q) succeeded; files in the directory: %q", name, got)
			continue
		}
		if !strings.Contains(err.Error(), "'?', '#' or a '%XX'") {
			t.Errorf("Open(%q) error = %v, want it to name the characters", name, err)
		}
		if ents, _ := os.ReadDir(dir); len(ents) != 0 {
			t.Errorf("Open(%q) refused but left files behind", name)
		}
	}
	// Ordinary names, including spaces, '&', accents and a '%' that is not an
	// escape (it opened that very file before), still open that file.
	for _, name := range []string{"plain.db", "a b.db", "a&b.db", "ça.db", "100%.db", "a%zzb.db", "a%4.db"} {
		p := filepath.Join(t.TempDir(), name)
		db, err := Open(p)
		if err != nil {
			t.Errorf("Open(%q): %v", name, err)
			continue
		}
		db.Close()
		if _, err := os.Stat(p); err != nil {
			t.Errorf("Open(%q) did not create that file: %v", name, err)
		}
	}
}
