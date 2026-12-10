package http

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

// spaces yields n bytes of leading JSON whitespace around a small entry, and
// counts what the server read.
type countingBody struct {
	r    io.Reader
	read int64
}

func (c *countingBody) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.read += int64(n)
	return n, err
}

func paddedEntry(total int) *countingBody {
	body := `{"original_input":"Bonjour","original_context":""}`
	return &countingBody{r: strings.NewReader(strings.Repeat(" ", total-len(body)) + body)}
}

func entryServer(created *int) http.Handler {
	return newServer(&fakeService{createFn: func(_ context.Context, in domain.NewEntryInput) (*domain.Entry, error) {
		*created++
		return &domain.Entry{ID: 1, OriginalInput: in.OriginalInput, CreatedAt: time.Now(), UpdatedAt: time.Now()}, nil
	}})
}

func TestOversizedBodyIsRefusedBeforeItIsRead(t *testing.T) {
	created := 0
	srv := entryServer(&created)
	body := paddedEntry(5 << 20)
	req := httptest.NewRequest(http.MethodPost, "/entries", body)
	req.ContentLength = 5 << 20
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge || created != 0 || body.read != 0 {
		t.Fatalf("status %d, entries created %d, bytes read %d; want 413, 0, 0", rec.Code, created, body.read)
	}
	if !strings.Contains(rec.Body.String(), "request body is too large") {
		t.Fatalf("body = %s", rec.Body.String())
	}
}

func TestOversizedBodyWithoutALengthIsReadOnlyUpToTheLimit(t *testing.T) {
	created := 0
	srv := entryServer(&created)
	body := paddedEntry(5 << 20)
	req := httptest.NewRequest(http.MethodPost, "/entries", body)
	req.ContentLength = -1 // chunked
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge || created != 0 || body.read > defaultBodyLimit+1 {
		t.Fatalf("status %d, entries created %d, bytes read %d; want 413, 0, at most %d", rec.Code, created, body.read, defaultBodyLimit+1)
	}
}

func TestBodiesUpToTheLimitReachTheHandler(t *testing.T) {
	for _, length := range []int64{defaultBodyLimit, -1} {
		created := 0
		srv := entryServer(&created)
		req := httptest.NewRequest(http.MethodPost, "/entries", paddedEntry(defaultBodyLimit))
		req.ContentLength = length
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated || created != 1 {
			t.Fatalf("length %d: status %d, created %d; body=%s", length, rec.Code, created, rec.Body.String())
		}
	}
}

// Every write route of the committed inventory has its own declared limit, so a
// new route cannot appear without someone choosing one; nothing else is listed.
func TestEveryWriteRouteHasABodyLimit(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "docs", "validation", "R6-ROUTES.json"))
	if err != nil {
		t.Fatal(err)
	}
	var inv inventoryFile
	if err := json.Unmarshal(raw, &inv); err != nil {
		t.Fatal(err)
	}
	writes := map[string]bool{}
	for _, r := range inv.Routes {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			continue
		}
		key := r.Method + " " + r.Path
		writes[key] = true
		if bodyLimits[key] <= 0 {
			t.Errorf("%s has no body limit in bodyLimits (body_limit.go)", key)
		}
	}
	if len(writes) == 0 {
		t.Fatal("no write route in the inventory")
	}
	for key := range bodyLimits {
		if !writes[key] {
			t.Errorf("bodyLimits lists %q, which is not a write route of the inventory", key)
		}
	}
}

// The routes that legitimately take large bodies still take them, and their own
// refusals stay in charge just above their own limits.
func TestLargeBodyRoutesKeepTheirOwnLimits(t *testing.T) {
	for key, own := range map[string]int64{
		"POST /speaking/takes/{id}/transcriptions": maxSpeakingAudioBody,
		"POST /learning-history/import-preview":    historyPreviewBytes + 1,
		"POST /captures":                           1 << 20,
		"POST /listening/materials":                maxListeningBody,
	} {
		if bodyLimits[key] < own {
			t.Errorf("%s: limit %d is below what the route accepts (%d)", key, bodyLimits[key], own)
		}
	}
	// A full-size recording passes the gate on the real route pattern.
	var got int64
	mux := http.NewServeMux()
	mux.HandleFunc("POST /speaking/takes/{id}/transcriptions", func(w http.ResponseWriter, r *http.Request) {
		got, _ = io.Copy(io.Discard, r.Body)
	})
	for _, length := range []int64{maxSpeakingAudioBody, -1} {
		req := httptest.NewRequest(http.MethodPost, "/speaking/takes/7/transcriptions", &countingBody{r: strings.NewReader(strings.Repeat("a", maxSpeakingAudioBody))})
		req.ContentLength = length
		rec := httptest.NewRecorder()
		limitBodies(mux).ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || got != maxSpeakingAudioBody {
			t.Fatalf("length %d: status %d, handler read %d of %d", length, rec.Code, got, maxSpeakingAudioBody)
		}
	}
}

// The limit applies with sign-in on as well, behind the gate: an anonymous
// request is refused without its body being read.
func TestBodyLimitSitsBehindSignIn(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	body := paddedEntry(5 << 20)
	req := httptest.NewRequest(http.MethodPost, "/entries", body)
	req.ContentLength = -1
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || body.read != 0 {
		t.Fatalf("anonymous: status %d, read %d", rec.Code, body.read)
	}
	req = httptest.NewRequest(http.MethodPost, "/entries", paddedEntry(5<<20))
	req.Header.Set("Authorization", "Bearer "+testToken)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("signed in: status %d, want 413", rec.Code)
	}
}
