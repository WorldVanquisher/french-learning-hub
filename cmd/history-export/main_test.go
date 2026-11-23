package main

// R6-WB-021: cmd/history-export had no test. These run the command's run()
// against an HTTP server whose body is the real learning_history_export_v1
// (application.HistoryExportService over an in-memory Speaking reader), so the
// footer and checksum are the server's, not a stub's.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"french-learning-app/internal/application"
	"french-learning-app/internal/domain"
)

const transcriptText = "Salut Léa ! Merci pour ton invitation."

type speakingReader struct{}

func (speakingReader) ListExercises(context.Context) ([]domain.SpeakingExercise, error) {
	return []domain.SpeakingExercise{{ID: 1, PromptID: "sp-invitation-reponse", Title: "Répondre à une invitation"}}, nil
}
func (speakingReader) ListTakes(context.Context, int64) ([]domain.SpeakingTake, error) {
	return []domain.SpeakingTake{{ID: 3, ExerciseID: 1, Number: 1, AudioSource: domain.SpeakingAudioNone, CreatedAt: time.Date(2026, 11, 22, 8, 0, 0, 0, time.UTC)}}, nil
}
func (speakingReader) ListTranscripts(context.Context, int64) ([]domain.SpeakingTranscript, error) {
	return []domain.SpeakingTranscript{{ID: 5, TakeID: 3, Version: 1, Text: transcriptText, WordCount: 6, Origin: "typed", CreatedAt: time.Date(2026, 11, 22, 8, 1, 0, 0, time.UTC)}}, nil
}
func (speakingReader) ListFeedback(context.Context, int64) ([]domain.SpeakingFeedback, error) {
	return nil, nil
}

type served struct {
	mu      sync.Mutex
	queries []string
	auth    []string
}

func server(t *testing.T) (*httptest.Server, *served) {
	t.Helper()
	svc := application.NewHistoryExportService(speakingReader{}, nil, nil, nil, nil)
	s := &served{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.queries = append(s.queries, r.URL.RawQuery)
		s.auth = append(s.auth, r.Header.Get("Authorization"))
		s.mu.Unlock()
		if r.URL.Path != "/learning-history/export" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		x, err := svc.Export(r.Context(), application.HistoryExportOptions{Transcripts: q.Get("transcripts") == "true", Notes: q.Get("notes") == "true"})
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if q.Get("format") == "text" {
			w.Write([]byte(application.HistoryText(x)))
			return
		}
		w.Write(x.Body)
	}))
	t.Cleanup(srv.Close)
	return srv, s
}

func clean(t *testing.T) {
	t.Helper()
	t.Setenv("FRENCH_HUB_URL", "")
	t.Setenv("FRENCH_HUB_TOKEN_FILE", "")
}

func TestHistoryExport_WritesBothFilesPrivatelyWithAValidFooter(t *testing.T) {
	clean(t)
	srv, s := server(t)
	dir := t.TempDir()
	if code := run([]string{"-dir", dir, "-name", "h", "-url", srv.URL}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	nd, err := os.ReadFile(filepath.Join(dir, "h.ndjson"))
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"h.ndjson", "h.txt"} {
		st, err := os.Stat(filepath.Join(dir, n))
		if err != nil || st.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v mode %v", n, err, st.Mode().Perm())
		}
	}
	// The footer is the last line: its record count and SHA-256 match the record lines.
	lines := bytes.Split(bytes.TrimRight(nd, "\n"), []byte("\n"))
	var header, footer map[string]any
	json.Unmarshal(lines[0], &header)
	json.Unmarshal(lines[len(lines)-1], &footer)
	if header["kind"] != "header" || footer["kind"] != "footer" || footer["format"] != "learning_history_export_v1" {
		t.Fatalf("frame: %v … %v", header, footer)
	}
	records := lines[1 : len(lines)-1]
	sum := sha256.Sum256(bytes.Join(records, []byte("\n")))
	if int(footer["records"].(float64)) != len(records) || footer["sha256"] != hex.EncodeToString(sum[:]) {
		t.Fatalf("footer %v does not match %d records", footer, len(records))
	}
	if len(s.queries) != 2 || s.queries[0] != "" || s.queries[1] != "format=text" {
		t.Fatalf("queries %q", s.queries)
	}
	// Texts are optional and off by default: the transcript is omitted from both files.
	txt, _ := os.ReadFile(filepath.Join(dir, "h.txt"))
	if bytes.Contains(nd, []byte(transcriptText)) || bytes.Contains(txt, []byte(transcriptText)) {
		t.Fatal("a transcript was exported without -transcripts")
	}
	if !bytes.Contains(nd, []byte(`"transcripts_state":"omitted"`)) || !strings.Contains(string(txt), "[text omitted]") {
		t.Fatalf("omitted text not marked:\n%s\n%s", nd, txt)
	}
}

func TestHistoryExport_TextsOnlyOnRequest(t *testing.T) {
	clean(t)
	srv, s := server(t)
	dir := t.TempDir()
	if code := run([]string{"-dir", dir, "-name", "full", "-url", srv.URL, "-transcripts", "-notes"}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	nd, _ := os.ReadFile(filepath.Join(dir, "full.ndjson"))
	txt, _ := os.ReadFile(filepath.Join(dir, "full.txt"))
	if !bytes.Contains(nd, []byte(transcriptText)) || !strings.Contains(string(txt), transcriptText) {
		t.Fatal("-transcripts did not include the transcript")
	}
	if s.queries[0] != "notes=true&transcripts=true" || s.queries[1] != "format=text&notes=true&transcripts=true" {
		t.Fatalf("queries %q", s.queries)
	}
}

func TestHistoryExport_NeverOverwrites(t *testing.T) {
	clean(t)
	srv, s := server(t)
	for _, existing := range []string{"h.ndjson", "h.txt"} {
		dir := t.TempDir()
		keep := []byte("an earlier export the learner keeps")
		os.WriteFile(filepath.Join(dir, existing), keep, 0o600)
		before := len(s.queries)
		if code := run([]string{"-dir", dir, "-name", "h", "-url", srv.URL}); code != 1 {
			t.Fatalf("%s exists: exit %d, want 1", existing, code)
		}
		if got, _ := os.ReadFile(filepath.Join(dir, existing)); !bytes.Equal(got, keep) {
			t.Fatalf("%s was overwritten", existing)
		}
		entries, _ := os.ReadDir(dir)
		if len(entries) != 1 {
			t.Fatalf("%s exists: other files were written: %v", existing, entries)
		}
		if len(s.queries) != before {
			t.Fatalf("%s exists: the server was asked anyway", existing)
		}
	}
	// A symlink in the way is refused too (never followed).
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "elsewhere")
	os.Symlink(target, filepath.Join(dir, "h.ndjson"))
	if code := run([]string{"-dir", dir, "-name", "h", "-url", srv.URL}); code != 1 {
		t.Fatalf("symlink: exit %d", code)
	}
	if _, err := os.Lstat(target); err == nil {
		t.Fatal("the symlink was followed")
	}
}

func TestHistoryExport_UnsafeNamesAndUsage(t *testing.T) {
	clean(t)
	srv, s := server(t)
	dir := t.TempDir()
	for _, name := range []string{"../escape", "a/b", ".hidden", ".."} {
		if code := run([]string{"-dir", dir, "-name", name, "-url", srv.URL}); code != 1 {
			t.Errorf("name %q: exit %d, want 1", name, code)
		}
	}
	if code := run([]string{"-dir", filepath.Join(dir, "missing"), "-name", "h", "-url", srv.URL}); code != 1 {
		t.Errorf("missing directory: exit %d", code)
	}
	if code := run([]string{"-bogus"}); code != 2 {
		t.Errorf("unknown flag: exit %d", code)
	}
	if len(s.queries) != 0 {
		t.Fatalf("refused runs reached the server: %q", s.queries)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("refused runs wrote %v", entries)
	}
}

func TestHistoryExport_URLFromEnvironmentAndTokenFile(t *testing.T) {
	clean(t)
	srv, s := server(t)
	t.Setenv("FRENCH_HUB_URL", srv.URL)
	tok := filepath.Join(t.TempDir(), "token")
	os.WriteFile(tok, []byte("tok_abcdefghijklmnop\n"), 0o600)
	t.Setenv("FRENCH_HUB_TOKEN_FILE", tok)
	if code := run([]string{"-dir", t.TempDir(), "-name", "h"}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if len(s.auth) != 2 || s.auth[0] != "Bearer tok_abcdefghijklmnop" {
		t.Fatalf("auth headers %q", s.auth)
	}
	// A readable-by-others token file is refused before any request (exit 2).
	os.Chmod(tok, 0o644)
	before := len(s.queries)
	if code := run([]string{"-dir", t.TempDir(), "-name", "h2"}); code != 2 {
		t.Fatalf("world-readable token: exit %d", code)
	}
	if len(s.queries) != before {
		t.Fatal("a refused token file still reached the server")
	}
}

func TestHistoryExport_ServerErrorWritesNothing(t *testing.T) {
	clean(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("format") == "text" {
			http.Error(w, "boom", http.StatusInternalServerError)
			return
		}
		w.Write([]byte("{}\n"))
	}))
	defer srv.Close()
	dir := t.TempDir()
	if code := run([]string{"-dir", dir, "-name", "h", "-url", srv.URL}); code != 1 {
		t.Fatalf("exit %d", code)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("a failed export left %v", entries)
	}
}
