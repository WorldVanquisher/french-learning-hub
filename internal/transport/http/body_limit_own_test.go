package http

import (
	"net/http"
	"strings"
	"testing"

	"french-learning-app/internal/application"
)

// F37E-001: a route with a smaller limit of its own answers a body above that
// limit (but under the outer 256 KiB) with 413, like the outer limit does, not
// with the handler's 400 "invalid body" message. A small malformed body still
// answers 400.
func TestHandlersOwnSmallerLimitsAnswer413(t *testing.T) {
	h := NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		WithSavedPhrases(application.NewSavedPhraseService(nil)),
		WithContentErrorReports(application.NewContentErrorReportService(nil)),
		WithConceptSuggestions(application.NewConceptSuggestionService(nil, nil)),
		WithVocabulary(application.NewVocabularyService(nil, nil)),
		WithListening(application.NewListeningService(nil, nil)),
	).Routes()
	// A negative size pads after the object instead of before it.
	padded := func(n int, body string) string {
		if n < 0 {
			return body + strings.Repeat(" ", -n-len(body))
		}
		return strings.Repeat(" ", n-len(body)) + body
	}
	key := map[string]string{"Idempotency-Key": "123e4567-e89b-42d3-a456-426614174000", "Content-Type": "application/json"}
	for _, tc := range []struct {
		name, path string
		size       int
		hdr        map[string]string
	}{
		{"saved phrase (16 KiB)", "/saved-phrases", 20 << 10, nil},
		{"content error report (16 KiB)", "/content-error-reports", 20 << 10, nil},
		{"suggestion run (16 KiB)", "/concept-suggestion-runs", 20 << 10, key},
		{"suggestion run, trailing space (16 KiB)", "/concept-suggestion-runs", -(20 << 10), key},
		{"listening material, trailing space (32 KiB)", "/listening/materials", -(40 << 10), nil},
		{"suggestion confirm (4 KiB)", "/concept-suggestion-items/1/confirm", 8 << 10, nil},
		{"vocabulary save (4 KiB)", "/vocabulary/1", 8 << 10, nil},
	} {
		method := http.MethodPost
		if strings.HasPrefix(tc.path, "/vocabulary/") {
			method = http.MethodPut
		}
		rec := do(h, method, tc.path, padded(tc.size, `{}`), tc.hdr)
		if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "request body is too large") {
			t.Errorf("%s: %d bytes: status %d %s; want 413 request body is too large", tc.name, tc.size, rec.Code, rec.Body.String())
		}
		rec = do(h, method, tc.path, `{`, tc.hdr)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: malformed small body: status %d %s; want 400", tc.name, rec.Code, rec.Body.String())
		}
	}
}

// Sign-in reads at most 4 KiB itself, under its outer 8 KiB: both body forms
// above 4 KiB answer 413.
func TestSignInBodyAboveItsOwnLimitAnswers413(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	for ct, body := range map[string]string{
		"application/json":                  strings.Repeat(" ", 6<<10) + `{"password":"x"}`,
		"application/x-www-form-urlencoded": "password=" + strings.Repeat("a", 6<<10),
	} {
		rec := do(h, http.MethodPost, "/auth/login", body, map[string]string{"Content-Type": ct})
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Errorf("%s: status %d %s; want 413", ct, rec.Code, rec.Body.String())
		}
		rec = do(h, http.MethodPost, "/auth/login", "{", map[string]string{"Content-Type": "application/json"})
		if rec.Code != http.StatusBadRequest {
			t.Errorf("malformed: status %d; want 400", rec.Code)
		}
	}
}
