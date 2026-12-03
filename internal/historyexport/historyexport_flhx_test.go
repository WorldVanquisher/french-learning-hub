package historyexport

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// FLHA-20261125 lane history (FLHX-HIST-005…007). Synthetic data only.

const flhxHead = `{"format":"learning_history_export_v1","kind":"header"}`

// flhxExport is a valid export around the given record lines.
func flhxExport(records ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(records, "\n")))
	foot := fmt.Sprintf(`{"format":"learning_history_export_v1","kind":"footer","records":%d,"sha256":%q}`, len(records), hex.EncodeToString(sum[:]))
	return strings.Join(append(append([]string{flhxHead}, records...), foot), "\n") + "\n"
}

// flhxServe answers the NDJSON and the text copy with the given bodies.
func flhxServe(t *testing.T, ndjson, text string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("format") == "text" {
			w.Write([]byte(text))
			return
		}
		w.Write([]byte(ndjson))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func flhxEmptyDir(t *testing.T, name, dir string) {
	t.Helper()
	if left, err := os.ReadDir(dir); err != nil || len(left) != 0 {
		t.Errorf("%s: files left behind: %v %v", name, left, err)
	}
}

func TestFLHXHist005_NDJSONIsVerifiedBeforeAnyFileIsWritten(t *testing.T) {
	a := `{"key":"entry:capture:a","kind":"entry"}`
	b := `{"key":"entry:capture:b","kind":"entry"}`
	good := flhxExport(a, b)
	lines := strings.Split(strings.TrimSuffix(good, "\n"), "\n")
	join := func(ls ...string) string { return strings.Join(ls, "\n") + "\n" }
	head, foot := lines[0], lines[3]
	bad := []struct{ name, body, says string }{
		{"empty", "", "header"},
		{"a web page", "<!doctype html><title>Sign in</title>\n", "line 1 is not complete JSON"},
		{"another JSON answer", `{"error":"not found"}` + "\n", "header"},
		{"another format", join(`{"kind":"header","format":"speaking_attempt_export_v1"}`, a, b, foot), "header"},
		{"no header", join(a, b, foot), "header"},
		{"header only", join(head), "footer"},
		{"no footer", join(head, a, b), "footer"},
		{"cut inside a line", good[:len(good)-30], "line 4 is not complete JSON"},
		{"a line after the footer", good + a + "\n", "footer"},
		{"a record removed", join(head, a, foot), "record count"},
		{"a record added", join(head, a, b, b, foot), "record count"},
		{"no count", join(head, `{"kind":"footer","sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}`), "record count"},
		{"a record edited", strings.Replace(good, "capture:b", "capture:c", 1), "SHA-256"},
		{"records swapped", join(head, b, a, foot), "SHA-256"},
		{"no checksum", join(head, `{"kind":"footer","records":0}`), "SHA-256"},
	}
	for _, c := range bad {
		srv := flhxServe(t, c.body, "readable")
		dir := t.TempDir()
		files, err := Run(srv.Client(), srv.URL, dir, "day", Options{})
		if err == nil || !strings.Contains(err.Error(), c.says) || !strings.Contains(err.Error(), "nothing was written") || files != nil {
			t.Errorf("%s: %v %v, want an error naming %q", c.name, files, err, c.says)
		}
		flhxEmptyDir(t, c.name, dir)
	}
	// Valid files are written byte for byte, as the reader would take them: no
	// records, blank lines, CRLF line ends.
	for name, body := range map[string]string{
		"two records": good, "no records": flhxExport(), "blank lines": strings.ReplaceAll(good, "\n", "\n\n"),
		"CRLF": strings.ReplaceAll(good, "\n", "\r\n"), "no final newline": strings.TrimSuffix(good, "\n"),
	} {
		srv := flhxServe(t, body, "readable")
		dir := t.TempDir()
		files, err := Run(srv.Client(), srv.URL, dir, "day", Options{})
		if err != nil || len(files) != 2 {
			t.Errorf("%s: %v %v", name, files, err)
			continue
		}
		if got, _ := os.ReadFile(files[0].Path); string(got) != body {
			t.Errorf("%s: the file differs from the response: %q", name, got)
		}
	}
}

func TestFLHXHist006_OversizedResponseIsRefusedNotTruncated(t *testing.T) {
	if maxResponseBytes != 64<<20 {
		t.Fatalf("default limit %d", maxResponseBytes)
	}
	nd := flhxExport(`{"key":"entry:capture:a","kind":"entry"}`)
	limit := len(nd) + 10
	old := maxResponseBytes
	maxResponseBytes = int64(limit)
	t.Cleanup(func() { maxResponseBytes = old })
	exact := strings.Repeat("x", limit)
	// Blank lines are outside the checksum, so a valid export can be padded to any size.
	pad := func(n int) string { return nd + strings.Repeat("\n", n-len(nd)) }
	for _, c := range []struct{ name, ndjson, text string }{
		{"long text copy", nd, exact + "y"},
		{"long NDJSON", pad(limit + 1), "readable"},
		// Cut at the limit this would still be a valid export.
		{"much longer NDJSON", pad(limit * 3), "readable"},
	} {
		srv := flhxServe(t, c.ndjson, c.text)
		dir := t.TempDir()
		files, err := Run(srv.Client(), srv.URL, dir, "day", Options{})
		if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("%d-byte limit", limit)) || files != nil {
			t.Errorf("%s: %v %v", c.name, files, err)
		}
		flhxEmptyDir(t, c.name, dir)
	}
	// Exactly the limit is accepted, for both formats, and written whole.
	srv := flhxServe(t, pad(limit), exact)
	files, err := Run(srv.Client(), srv.URL, t.TempDir(), "day", Options{})
	if err != nil || len(files) != 2 {
		t.Fatalf("at the limit: %v %v", files, err)
	}
	for i, want := range []string{pad(limit), exact} {
		if got, _ := os.ReadFile(files[i].Path); string(got) != want {
			t.Errorf("file %d: %d bytes, want %d", i, len(got), len(want))
		}
	}
}

var errDisk = errors.New("no space left on device")

// flhxFail makes the write, or the close, of files ending in ext fail: a
// failing write has stored part of the data, a failing close has closed.
func flhxFail(t *testing.T, step, ext string) {
	t.Helper()
	oldWrite, oldClose := writeData, closeFile
	t.Cleanup(func() { writeData, closeFile = oldWrite, oldClose })
	writeData, closeFile = oldWrite, oldClose
	switch step {
	case "write":
		writeData = func(f *os.File, data []byte) error {
			if filepath.Ext(f.Name()) != ext {
				return oldWrite(f, data)
			}
			if err := oldWrite(f, data[:len(data)/2]); err != nil {
				return err
			}
			return errDisk
		}
	case "close":
		closeFile = func(f *os.File) error {
			if err := oldClose(f); err != nil || filepath.Ext(f.Name()) != ext {
				return err
			}
			return errDisk
		}
	}
}

func TestFLHXHist007_FailedWriteLeavesNoPartialFile(t *testing.T) {
	for _, step := range []string{"write", "close"} {
		for _, ext := range []string{".ndjson", ".txt"} {
			name := step + " " + ext
			t.Run(name, func(t *testing.T) {
				flhxFail(t, step, ext)
				// WriteNew alone removes the file it created.
				dir := t.TempDir()
				if err := WriteNew(filepath.Join(dir, "one"+ext), []byte("some data")); !errors.Is(err, errDisk) {
					t.Errorf("WriteNew: %v", err)
				}
				flhxEmptyDir(t, "WriteNew", dir)
				// Run leaves neither file, and touches nothing else.
				dir = t.TempDir()
				other := filepath.Join(dir, "keep.txt")
				if err := os.WriteFile(other, []byte("keep"), 0o600); err != nil {
					t.Fatal(err)
				}
				srv := flhxServe(t, flhxExport(), "readable")
				if files, err := Run(srv.Client(), srv.URL, dir, "day", Options{}); !errors.Is(err, errDisk) || files != nil {
					t.Errorf("Run: %v %v", files, err)
				}
				if left, _ := os.ReadDir(dir); len(left) != 1 || left[0].Name() != "keep.txt" {
					t.Errorf("Run left %v", left)
				}
			})
		}
	}
	t.Run("a file this call did not create stays", func(t *testing.T) {
		// An existing file: refused, not removed.
		path := filepath.Join(t.TempDir(), "mine.txt")
		if err := os.WriteFile(path, []byte("keep"), 0o600); err != nil {
			t.Fatal(err)
		}
		flhxFail(t, "write", ".txt")
		if err := WriteNew(path, []byte("x")); err == nil {
			t.Fatal("overwrote")
		}
		if got, _ := os.ReadFile(path); string(got) != "keep" {
			t.Fatalf("existing file: %q", got)
		}
		// Another file put in the new one's place before the write failed.
		path = filepath.Join(t.TempDir(), "swapped.txt")
		writeData = func(f *os.File, _ []byte) error {
			if err := os.Remove(path); err != nil {
				return err
			}
			if err := os.WriteFile(path, []byte("someone else's"), 0o600); err != nil {
				return err
			}
			return errDisk
		}
		if err := WriteNew(path, []byte("x")); !errors.Is(err, errDisk) {
			t.Fatalf("swapped: %v", err)
		}
		if got, _ := os.ReadFile(path); string(got) != "someone else's" {
			t.Fatalf("another file was removed or changed: %q", got)
		}
	})
}
