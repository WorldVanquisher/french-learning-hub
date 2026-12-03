package http

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// signInStack is the server's handler order with FLH_AUTH_MODE=session and the
// workbench on: the gated API, the workbench (API also under /api), and the
// browser boundary outermost.
func signInStack(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>x</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	api, _ := gated(t, sessionConfig(t))
	wb, err := NewWorkbenchHandler(api, dir)
	if err != nil {
		t.Fatal(err)
	}
	h, err := NewBrowserBoundary(wb, boundaryPolicy())
	if err != nil {
		t.Fatal(err)
	}
	return h
}

// browserSignIn sends what the sign-in page's form sends: a urlencoded
// password, plus whatever Origin/Fetch Metadata the browser adds.
func browserSignIn(h http.Handler, method, path, host, contentType, password string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(url.Values{"password": {password}}.Encode()))
	req.Host = host
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func hasSessionCookie(rec *httptest.ResponseRecorder) bool {
	for _, c := range rec.Result().Cookies() {
		if c.Name == AuthCookieName && c.Value != "" {
			return true
		}
	}
	return false
}

// Browsers send Origin (and usually Sec-Fetch-Site) on a form POST. The
// sign-in page is a script-free form, so its POST must get through the browser
// boundary and sign in, at the root and under the workbench's /api prefix.
func TestBrowserBoundaryAdmitsSameOriginSignInForm(t *testing.T) {
	const form = "application/x-www-form-urlencoded"
	for _, tc := range []struct {
		name, path, host, contentType string
		hdr                           map[string]string
	}{
		{"root, fetch metadata", "/auth/login", "localhost:8080", form, map[string]string{"Origin": "http://localhost:8080", "Sec-Fetch-Site": "same-origin"}},
		{"workbench prefix", "/api/auth/login", "localhost:8080", form, map[string]string{"Origin": "http://localhost:8080", "Sec-Fetch-Site": "same-origin"}},
		{"origin only", "/api/auth/login", "127.0.0.1:8080", form, map[string]string{"Origin": "http://127.0.0.1:8080"}},
		{"NAS name", "/api/auth/login", "nas.home:8080", form, map[string]string{"Origin": "http://nas.home:8080", "Sec-Fetch-Site": "same-origin"}},
		{"trusted TLS proxy origin", "/api/auth/login", "localhost:8080", form, map[string]string{"Origin": "https://nas.home", "Sec-Fetch-Site": "same-origin"}},
		{"charset parameter", "/auth/login", "localhost:8080", form + "; charset=UTF-8", map[string]string{"Origin": "http://localhost:8080", "Sec-Fetch-Site": "same-origin"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := signInStack(t)
			rec := browserSignIn(h, http.MethodPost, tc.path, tc.host, tc.contentType, testPassword, tc.hdr)
			if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/" || !hasSessionCookie(rec) {
				t.Fatalf("browser form sign-in: status=%d location=%q body=%s", rec.Code, rec.Header().Get("Location"), rec.Body.String())
			}
			wrong := browserSignIn(h, http.MethodPost, tc.path, tc.host, tc.contentType, "not the password", tc.hdr)
			if wrong.Code != http.StatusUnauthorized || hasSessionCookie(wrong) {
				t.Fatalf("wrong password through the form: status=%d", wrong.Code)
			}
		})
	}
}

// The form is admitted only after the boundary's Origin and Fetch Metadata
// checks: the same form posted from any other site, with the right password,
// is still refused before the sign-in handler runs.
func TestBrowserBoundaryRefusesCrossSiteSignInForm(t *testing.T) {
	const form = "application/x-www-form-urlencoded"
	for _, tc := range []struct {
		name, path string
		hdr        map[string]string
	}{
		{"cross-site", "/auth/login", map[string]string{"Origin": "https://attacker.example", "Sec-Fetch-Site": "cross-site"}},
		{"cross-site under /api", "/api/auth/login", map[string]string{"Origin": "https://attacker.example", "Sec-Fetch-Site": "cross-site"}},
		{"cross origin without metadata", "/api/auth/login", map[string]string{"Origin": "https://attacker.example"}},
		{"misleading metadata", "/auth/login", map[string]string{"Origin": "http://attacker.example", "Sec-Fetch-Site": "same-origin"}},
		{"other port", "/auth/login", map[string]string{"Origin": "http://localhost:9000", "Sec-Fetch-Site": "same-site"}},
		{"null origin", "/auth/login", map[string]string{"Origin": "null", "Sec-Fetch-Site": "same-origin"}},
		{"cross-site metadata only", "/auth/login", map[string]string{"Sec-Fetch-Site": "cross-site"}},
		{"same-site metadata only", "/api/auth/login", map[string]string{"Sec-Fetch-Site": "same-site"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := browserSignIn(signInStack(t), http.MethodPost, tc.path, "localhost:8080", form, testPassword, tc.hdr)
			if rec.Code != http.StatusForbidden || hasSessionCookie(rec) {
				t.Fatalf("cross-site form sign-in: status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

// Only the sign-in form is exempt from the JSON rule: other routes, other
// methods, other path spellings and other body types stay 415 even from the
// same origin.
func TestBrowserBoundarySignInFormExemptionIsNarrow(t *testing.T) {
	const form = "application/x-www-form-urlencoded"
	sameOrigin := map[string]string{"Origin": "http://localhost:8080", "Sec-Fetch-Site": "same-origin"}
	for _, tc := range []struct {
		name, method, path, contentType string
	}{
		{"form to another route", http.MethodPost, "/api/entries", form},
		{"form to logout", http.MethodPost, "/auth/logout", form},
		{"trailing slash", http.MethodPost, "/auth/login/", form},
		{"encoded path", http.MethodPost, "/auth/log%69n", form},
		{"other method", http.MethodPut, "/auth/login", form},
		{"multipart", http.MethodPost, "/auth/login", "multipart/form-data; boundary=x"},
		{"text/plain", http.MethodPost, "/auth/login", "text/plain"},
		{"missing type", http.MethodPost, "/auth/login", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := browserSignIn(signInStack(t), tc.method, tc.path, "localhost:8080", tc.contentType, testPassword, sameOrigin)
			if rec.Code != http.StatusUnsupportedMediaType || hasSessionCookie(rec) {
				t.Fatalf("status=%d want 415 body=%s", rec.Code, rec.Body.String())
			}
		})
	}
	t.Run("two content types", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(url.Values{"password": {testPassword}}.Encode()))
		req.Host = "localhost:8080"
		req.Header.Set("Origin", "http://localhost:8080")
		req.Header.Add("Content-Type", form)
		req.Header.Add("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		signInStack(t).ServeHTTP(rec, req)
		if rec.Code != http.StatusUnsupportedMediaType || hasSessionCookie(rec) {
			t.Fatalf("status=%d want 415", rec.Code)
		}
	})
}
