package http

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

const testPassword = "correct horse battery staple"
const testToken = "tok_0123456789abcdefghijklmnopqrstuvwxyz"

func secretFile(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(p, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
	return p
}

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func sessionConfig(t *testing.T) AuthConfig {
	t.Helper()
	cfg, err := LoadAuthConfig(env(map[string]string{
		"FLH_AUTH_MODE":          "session",
		"FLH_AUTH_PASSWORD_FILE": secretFile(t, testPassword+"\n", 0o600),
		"FLH_AUTH_TOKEN_FILE":    secretFile(t, testToken+"\n", 0o600),
	}))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// gated returns the API with the gate on, a controllable clock, and the gate.
func gated(t *testing.T, cfg AuthConfig) (http.Handler, *time.Time) {
	t.Helper()
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	h := NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		WithReadiness(func(context.Context) error { return nil }), WithAuth(cfg))
	h.auth.now = func() time.Time { return now }
	return h.Routes(), &now
}

func do(h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func login(t *testing.T, h http.Handler) *http.Cookie {
	t.Helper()
	rec := do(h, http.MethodPost, "/auth/login", `{"password":"`+testPassword+`"}`, map[string]string{"Content-Type": "application/json"})
	if rec.Code != http.StatusNoContent {
		t.Fatalf("login: %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == AuthCookieName {
			return c
		}
	}
	t.Fatal("no session cookie")
	return nil
}

func TestLoadAuthConfig(t *testing.T) {
	good := secretFile(t, testPassword, 0o600)
	cases := []struct {
		name string
		env  map[string]string
		want string // "" = ok
	}{
		{"default off", map[string]string{}, ""},
		{"explicit off", map[string]string{"FLH_AUTH_MODE": "off"}, ""},
		{"off with a stray password file", map[string]string{"FLH_AUTH_PASSWORD_FILE": good}, "FLH_AUTH_MODE is off"},
		{"unknown mode", map[string]string{"FLH_AUTH_MODE": "basic"}, "unknown FLH_AUTH_MODE"},
		{"session without password file", map[string]string{"FLH_AUTH_MODE": "session"}, "FLH_AUTH_PASSWORD_FILE is required"},
		{"world-readable password file", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": secretFile(t, testPassword, 0o644)}, "chmod 600"},
		{"short password", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": secretFile(t, "short", 0o600)}, "at least 12"},
		{"short token", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_TOKEN_FILE": secretFile(t, "tooshort", 0o600)}, "at least 32"},
		{"ttl too long", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_SESSION_TTL": "800h"}, "FLH_AUTH_SESSION_TTL"},
		{"bad cookie mode", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_COOKIE_SECURE": "never"}, "auto or always"},
		{"session ok", map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_SESSION_TTL": "2h"}, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg, err := LoadAuthConfig(env(c.env))
			if c.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
			for _, secret := range []string{testPassword, "tooshort", `"short"`} {
				if strings.Contains(err.Error(), secret) {
					t.Fatalf("error leaks a secret: %v", err)
				}
			}
			_ = cfg
		})
	}
}

// Off (and no WithAuth at all) is the previous behaviour: no gate, no /auth route.
func TestAuthOffChangesNothing(t *testing.T) {
	off, err := LoadAuthConfig(env(nil))
	if err != nil {
		t.Fatal(err)
	}
	for name, h := range map[string]http.Handler{
		"WithAuth(off)": NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil, WithAuth(off)).Routes(),
		"no WithAuth":   NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil).Routes(),
	} {
		// an invalid ID is refused by the handler itself (400), which shows no gate ran
		if rec := do(h, http.MethodGet, "/entries/not-a-number", "", nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: /entries/not-a-number answered %d with authentication off, want the handler's 400", name, rec.Code)
		}
		if rec := do(h, http.MethodGet, "/auth/login", "", nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s: /auth/login exists with authentication off (%d)", name, rec.Code)
		}
	}
}

type inventoryFile struct {
	Routes []struct {
		Method         string `json:"method"`
		Path           string `json:"path"`
		Public         bool   `json:"public"`
		RegisteredWhen string `json:"registered_when"`
	} `json:"routes"`
}

// Every private route of the committed inventory, every method, is refused
// anonymously before its handler runs (the handlers here have nil services).
func TestEveryPrivateRouteRejectsAnonymousRequests(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "docs", "validation", "R6-ROUTES.json"))
	if err != nil {
		t.Fatal(err)
	}
	var inv inventoryFile
	if err := json.Unmarshal(raw, &inv); err != nil {
		t.Fatal(err)
	}
	h, _ := gated(t, sessionConfig(t))
	param := regexp.MustCompile(`\{[^}]+\}`)
	checked := 0
	for _, r := range inv.Routes {
		if r.Public {
			continue
		}
		path := param.ReplaceAllString(r.Path, "1")
		for _, hdr := range []map[string]string{nil, {"Cookie": AuthCookieName + "=forged"}, {"Authorization": "Bearer wrong-token-0123456789abcdefghijkl"}, {"Authorization": "Basic Zm9vOmJhcg=="}} {
			rec := do(h, r.Method, path, "{}", hdr)
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("%s %s with %v: got %d, want 401", r.Method, r.Path, hdr, rec.Code)
			}
			if rec.Body.String() != "{\"error\":\"authentication required\"}\n" {
				t.Errorf("%s %s: the refusal must not vary: %q", r.Method, r.Path, rec.Body.String())
			}
		}
		checked++
	}
	if checked < 120 {
		t.Fatalf("only %d private routes checked; the inventory looks truncated", checked)
	}
}

func TestHealthAndReadinessUnchangedBySession(t *testing.T) {
	off := NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		WithReadiness(func(context.Context) error { return nil })).Routes()
	on, _ := gated(t, sessionConfig(t))
	for _, p := range []string{"/healthz", "/readyz"} {
		for _, m := range []string{http.MethodGet, http.MethodHead} {
			a, b := do(off, m, p, "", nil), do(on, m, p, "", nil)
			if a.Code != b.Code || a.Body.String() != b.Body.String() || a.Code != http.StatusOK {
				t.Errorf("%s %s: off %d %q, session %d %q", m, p, a.Code, a.Body.String(), b.Code, b.Body.String())
			}
		}
	}
}

func TestSessionLifecycle(t *testing.T) {
	h, now := gated(t, sessionConfig(t))
	if rec := do(h, http.MethodPost, "/auth/login", `{"password":"wrong password!!"}`, map[string]string{"Content-Type": "application/json"}); rec.Code != http.StatusUnauthorized || len(rec.Result().Cookies()) != 0 {
		t.Fatalf("wrong password: %d cookies %v", rec.Code, rec.Result().Cookies())
	}
	c := login(t, h)
	if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Secure || c.MaxAge != int(defaultSessionTTL/time.Second) {
		t.Fatalf("cookie attributes: %+v", c)
	}
	cookie := map[string]string{"Cookie": AuthCookieName + "=" + c.Value}
	if rec := do(h, http.MethodGet, "/auth/session", "", cookie); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"method":"session"`) {
		t.Fatalf("session: %d %s", rec.Code, rec.Body.String())
	}
	if rec := do(h, http.MethodGet, "/entries/not-a-number", "", cookie); rec.Code != http.StatusBadRequest {
		t.Fatalf("a signed-in request did not reach its handler: %d", rec.Code)
	}
	// Expiry is absolute.
	*now = now.Add(defaultSessionTTL)
	if rec := do(h, http.MethodGet, "/entries/not-a-number", "", cookie); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expired session admitted: %d", rec.Code)
	}
	// Logout ends the session and clears the cookie.
	c2 := login(t, h)
	cookie2 := map[string]string{"Cookie": AuthCookieName + "=" + c2.Value}
	rec := do(h, http.MethodPost, "/auth/logout", "", cookie2)
	if rec.Code != http.StatusNoContent || rec.Result().Cookies()[0].MaxAge >= 0 {
		t.Fatalf("logout: %d %v", rec.Code, rec.Result().Cookies())
	}
	if rec := do(h, http.MethodGet, "/entries/not-a-number", "", cookie2); rec.Code != http.StatusUnauthorized {
		t.Fatalf("logged-out session admitted: %d", rec.Code)
	}
	if rec := do(h, http.MethodPost, "/auth/logout", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous logout must be refused by the gate: %d", rec.Code)
	}
}

func TestSecureCookieOverTLSAndAlways(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	req := httptest.NewRequest(http.MethodPost, "https://flh.example/auth/login", strings.NewReader(`{"password":"`+testPassword+`"}`))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if c := rec.Result().Cookies(); rec.Code != http.StatusNoContent || !c[0].Secure {
		t.Fatalf("https sign-in: %d %v", rec.Code, c)
	}
	cfg := sessionConfig(t)
	cfg.CookieSecure = "always"
	h2, _ := gated(t, cfg)
	if c := login(t, h2); !c.Secure {
		t.Fatal("FLH_AUTH_COOKIE_SECURE=always must set Secure over plain http too")
	}
}

func TestFormSignInRedirectsToWorkbench(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	page := do(h, http.MethodGet, "/auth/login", "", nil)
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), `action="login"`) || strings.Contains(page.Body.String(), "<script") {
		t.Fatalf("sign-in page: %d", page.Code)
	}
	rec := do(h, http.MethodPost, "/auth/login", "password="+strings.ReplaceAll(testPassword, " ", "+"), map[string]string{"Content-Type": "application/x-www-form-urlencoded"})
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/" || len(rec.Result().Cookies()) != 1 {
		t.Fatalf("form sign-in: %d %v", rec.Code, rec.Header())
	}
}

func TestFailedSignInsAreThrottled(t *testing.T) {
	h, now := gated(t, sessionConfig(t))
	for i := 0; i < loginFailures; i++ {
		do(h, http.MethodPost, "/auth/login", `{"password":"nope nope nope"}`, nil)
	}
	if rec := do(h, http.MethodPost, "/auth/login", `{"password":"`+testPassword+`"}`, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("after %d failures: %d", loginFailures, rec.Code)
	}
	*now = now.Add(loginWindow)
	login(t, h)
}

// signIn posts a JSON sign-in from remoteAddr with extra headers.
func signIn(h http.Handler, remoteAddr, password string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(`{"password":"`+password+`"}`))
	req.RemoteAddr = remoteAddr
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func lockOut(t *testing.T, h http.Handler, remoteAddr string, hdr map[string]string) {
	t.Helper()
	for i := 0; i < loginFailures; i++ {
		if rec := signIn(h, remoteAddr, "nope nope nope", hdr); rec.Code != http.StatusUnauthorized {
			t.Fatalf("failure %d from %s: %d", i, remoteAddr, rec.Code)
		}
	}
	rec := signIn(h, remoteAddr, testPassword, hdr)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("attacker %s not throttled: %d %v", remoteAddr, rec.Code, rec.Header())
	}
}

// R6-REL-051: one client's failures never lock another client out.
func TestThrottleIsPerClient(t *testing.T) {
	h, now := gated(t, sessionConfig(t))
	lockOut(t, h, "203.0.113.9:40000", nil)
	// another port of the attacker's address is the same client
	if rec := signIn(h, "203.0.113.9:40001", testPassword, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("same address, other port: %d", rec.Code)
	}
	// the owner's address still signs in, while the attacker keeps trying
	if rec := signIn(h, "192.0.2.10:5000", testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("owner locked out by another client: %d %s", rec.Code, rec.Body.String())
	}
	// without trusted proxies, a forged X-Forwarded-For does not escape the limit
	if rec := signIn(h, "203.0.113.9:40002", testPassword, map[string]string{"X-Forwarded-For": "198.51.100.7"}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("X-Forwarded-For honoured without a trusted proxy: %d", rec.Code)
	}
	// IPv6: counted per /64
	lockOut(t, h, "[2001:db8:1:2::1]:443", nil)
	if rec := signIn(h, "[2001:db8:1:2::ffff]:443", testPassword, nil); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("same /64 not throttled: %d", rec.Code)
	}
	if rec := signIn(h, "[2001:db8:1:3::1]:443", testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("other /64 throttled: %d", rec.Code)
	}
	// the count expires
	*now = now.Add(loginWindow)
	if rec := signIn(h, "203.0.113.9:40000", testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("after the window: %d", rec.Code)
	}
}

func TestThrottleSuccessClearsTheClientsFailures(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	for i := 0; i < loginFailures-1; i++ {
		signIn(h, "192.0.2.10:1", "nope nope nope", nil)
	}
	if rec := signIn(h, "192.0.2.10:1", testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("sign-in: %d", rec.Code)
	}
	for i := 0; i < loginFailures-1; i++ {
		signIn(h, "192.0.2.10:1", "nope nope nope", nil)
	}
	if rec := signIn(h, "192.0.2.10:1", testPassword, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("earlier failures still counted after a success: %d", rec.Code)
	}
}

func trustedConfig(t *testing.T, proxies string) AuthConfig {
	t.Helper()
	cfg, err := LoadAuthConfig(env(map[string]string{
		"FLH_AUTH_MODE":            "session",
		"FLH_AUTH_PASSWORD_FILE":   secretFile(t, testPassword, 0o600),
		"FLH_AUTH_TRUSTED_PROXIES": proxies,
	}))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestThrottleBehindTrustedProxy(t *testing.T) {
	h, _ := gated(t, trustedConfig(t, "10.0.0.0/8, 127.0.0.1"))
	proxy := "10.1.2.3:55555"
	// the attacker prepends a fake address; the proxy appends the real one
	lockOut(t, h, proxy, map[string]string{"X-Forwarded-For": "192.0.2.10, 203.0.113.9"})
	// the owner, behind the same proxy, still signs in
	if rec := signIn(h, proxy, testPassword, map[string]string{"X-Forwarded-For": "192.0.2.10"}); rec.Code != http.StatusNoContent {
		t.Fatalf("owner behind the proxy: %d", rec.Code)
	}
	// a chain of trusted proxies is skipped from the right
	if rec := signIn(h, proxy, testPassword, map[string]string{"X-Forwarded-For": "203.0.113.9, 127.0.0.1"}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("attacker behind two proxies: %d", rec.Code)
	}
	// an untrusted peer's header is ignored: it counts as itself
	if rec := signIn(h, "198.51.100.1:1", testPassword, map[string]string{"X-Forwarded-For": "203.0.113.9"}); rec.Code != http.StatusNoContent {
		t.Fatalf("untrusted peer: %d", rec.Code)
	}
	// X-Forwarded-Proto from the trusted proxy makes the cookie Secure
	rec := signIn(h, proxy, testPassword, map[string]string{"X-Forwarded-For": "192.0.2.11", "X-Forwarded-Proto": "https"})
	if c := rec.Result().Cookies(); rec.Code != http.StatusNoContent || len(c) != 1 || !c[0].Secure {
		t.Fatalf("https via trusted proxy: %d %v", rec.Code, c)
	}
	rec = signIn(h, "198.51.100.2:1", testPassword, map[string]string{"X-Forwarded-Proto": "https"})
	if c := rec.Result().Cookies(); len(c) != 1 || c[0].Secure {
		t.Fatalf("X-Forwarded-Proto honoured from an untrusted peer: %v", c)
	}
}

func TestTrustedProxiesConfig(t *testing.T) {
	good := secretFile(t, testPassword, 0o600)
	if _, err := LoadAuthConfig(env(map[string]string{"FLH_AUTH_TRUSTED_PROXIES": "127.0.0.1"})); err == nil || !strings.Contains(err.Error(), "FLH_AUTH_MODE is off") {
		t.Fatalf("trusted proxies with auth off: %v", err)
	}
	if _, err := LoadAuthConfig(env(map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_TRUSTED_PROXIES": "10.0.0.0/8,proxy.lan"})); err == nil || !strings.Contains(err.Error(), "proxy.lan") {
		t.Fatalf("bad entry: %v", err)
	}
	cfg, err := LoadAuthConfig(env(map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": good, "FLH_AUTH_TRUSTED_PROXIES": " 10.1.2.3/8 , ::1 "}))
	if err != nil || len(cfg.TrustedProxies) != 2 || cfg.TrustedProxies[0].String() != "10.0.0.0/8" || cfg.TrustedProxies[1].String() != "::1/128" {
		t.Fatalf("parsed: %v %v", cfg.TrustedProxies, err)
	}
}

// The throttle's memory is bounded: a flood of addresses never grows it past
// maxTrackedClients, and the newest client is always remembered.
func TestThrottleMemoryIsBounded(t *testing.T) {
	cfg := sessionConfig(t)
	h := NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil, WithAuth(cfg))
	now := time.Date(2026, 11, 22, 12, 0, 0, 0, time.UTC)
	h.auth.now = func() time.Time { return now }
	routes := h.Routes()
	for i := 0; i < maxTrackedClients+500; i++ {
		now = now.Add(time.Millisecond)
		addr := fmt.Sprintf("10.%d.%d.%d:1", (i>>16)&255, (i>>8)&255, i&255)
		signIn(routes, addr, "nope nope nope", nil)
	}
	h.auth.mu.Lock()
	n := len(h.auth.failures)
	_, newest := h.auth.failures[fmt.Sprintf("10.%d.%d.%d", ((maxTrackedClients+499)>>16)&255, ((maxTrackedClients+499)>>8)&255, (maxTrackedClients+499)&255)]
	_, oldest := h.auth.failures["10.0.0.0"]
	h.auth.mu.Unlock()
	if n > maxTrackedClients || !newest || oldest {
		t.Fatalf("tracked %d (max %d), newest kept %v, oldest kept %v", n, maxTrackedClients, newest, oldest)
	}
	// a locked-out client keeps its count while the flood goes on: at most loginFailures timestamps each
	for k, v := range h.auth.failures {
		if len(v) > loginFailures {
			t.Fatalf("%s holds %d timestamps", k, len(v))
		}
	}
}

func TestBearerTokenForCommandLineClients(t *testing.T) {
	h, _ := gated(t, sessionConfig(t))
	rec := do(h, http.MethodGet, "/auth/session", "", map[string]string{"Authorization": "Bearer " + testToken})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"method":"token"`) {
		t.Fatalf("token: %d %s", rec.Code, rec.Body.String())
	}
	cfg, err := LoadAuthConfig(env(map[string]string{"FLH_AUTH_MODE": "session", "FLH_AUTH_PASSWORD_FILE": secretFile(t, testPassword, 0o600)}))
	if err != nil {
		t.Fatal(err)
	}
	noToken, _ := gated(t, cfg)
	if rec := do(noToken, http.MethodGet, "/auth/session", "", map[string]string{"Authorization": "Bearer " + testToken}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("a token was accepted with no token file configured: %d", rec.Code)
	}
}

// The workbench serves its static files without a session (they hold no
// learner data) and gates the API under /api exactly like the root routes.
func TestWorkbenchPrefixIsGated(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>x</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	api, _ := gated(t, sessionConfig(t))
	wb, err := NewWorkbenchHandler(api, dir)
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]int{"/": 200, "/api/healthz": 200, "/api/entries": 401, "/entries": 401, "/api/auth/login": 200} {
		if rec := do(wb, http.MethodGet, path, "", nil); rec.Code != want {
			t.Errorf("GET %s: got %d, want %d", path, rec.Code, want)
		}
	}
}

// The public demo never passes WithAuth; its boundary still refuses /auth/*
// and private routes with 404 before any handler.
func TestPublicDemoBoundaryUnaffected(t *testing.T) {
	demo := NewPublicDemoBoundary(NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		WithReadiness(func(context.Context) error { return nil })).Routes(), false)
	for path, want := range map[string]int{"/healthz": 200, "/auth/login": 404, "/entries": 404, "/api/auth/session": 404} {
		if rec := do(demo, http.MethodGet, path, "", nil); rec.Code != want {
			t.Errorf("demo GET %s: got %d, want %d", path, rec.Code, want)
		}
	}
	if rec := do(demo, http.MethodPost, "/auth/login", "{}", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("demo POST /auth/login: %d", rec.Code)
	}
}
