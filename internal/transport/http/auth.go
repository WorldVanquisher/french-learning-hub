package http

// Single-learner access control for a private instance that is reachable from
// more than one machine (R6-REL-024/025, prototype until the owner chooses an
// option in docs/validation/R6-AUTH-DECISION.md).
//
// FLH_AUTH_MODE=off (the default) changes nothing: Routes() returns the API mux
// unwrapped and no /auth route exists, so daily local use, Compose and the
// public demo behave exactly as before.
//
// FLH_AUTH_MODE=session puts every API route behind one gate:
//   - /healthz, /readyz and POST/GET /auth/login stay anonymous;
//   - a browser signs in with the single learner's password (read from
//     FLH_AUTH_PASSWORD_FILE, never from a variable or flag) and receives an
//     HttpOnly, SameSite=Strict session cookie, Secure over HTTPS;
//   - a command-line client (cmd/capture, cmd/history-export) sends
//     `Authorization: Bearer <token>` with the token from FLH_AUTH_TOKEN_FILE;
//   - every other request without a valid session or token is 401 before any
//     handler runs, with the same body for "no cookie", "unknown" and "expired".
//
// Sessions live in memory: a restart signs everyone out, and there is no
// migration. Session IDs are 32 random bytes, stored only as SHA-256 digests;
// the password and token are compared in constant time. Repeated failed
// sign-ins are slowed per client (R6-REL-051): 5 failures inside one minute
// make that client wait, other clients are unaffected. Concurrent requests are
// held to the same number: the window is checked and a failure recorded in one
// step after the password is compared (settle). The client is the
// connection's address (an IPv6 address counts by its /64); only when the
// connection comes from FLH_AUTH_TRUSTED_PROXIES is the right-most untrusted
// X-Forwarded-For address used instead. At most maxTrackedClients clients are
// remembered; the one whose last failure is oldest is forgotten first. This is
// not an account lockout. Writes keep the browser boundary's Origin checks;
// SameSite=Strict keeps the cookie off cross-site requests.

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"
)

// AuthMode selects whether the API requires a session.
type AuthMode string

const (
	AuthOff     AuthMode = "off"
	AuthSession AuthMode = "session"

	// AuthCookieName is the session cookie. Its value is the session ID only.
	AuthCookieName = "flh_session"

	defaultSessionTTL = 12 * time.Hour
	maxSessionTTL     = 30 * 24 * time.Hour
	minPasswordRunes  = 12
	minTokenBytes     = 32
	loginWindow       = time.Minute
	loginFailures     = 5
	// maxTrackedClients bounds the throttle's memory (R6-REL-051).
	maxTrackedClients = 4096
)

// AuthConfig is the parsed FLH_AUTH_* configuration. Secrets are held as
// SHA-256 digests only.
type AuthConfig struct {
	Mode         AuthMode
	passwordHash []byte
	tokenHash    []byte
	SessionTTL   time.Duration
	// CookieSecure: "auto" (Secure when the request arrived over TLS or a
	// trusted proxy said https) or "always".
	CookieSecure string
	// TrustedProxies (FLH_AUTH_TRUSTED_PROXIES): connections from these
	// prefixes may name the client in X-Forwarded-For and the scheme in
	// X-Forwarded-Proto. Empty: both headers are ignored.
	TrustedProxies []netip.Prefix
}

// HasToken reports whether a command-line bearer token is configured.
func (c AuthConfig) HasToken() bool { return len(c.tokenHash) > 0 }

// LoadAuthConfig reads FLH_AUTH_MODE, FLH_AUTH_PASSWORD_FILE,
// FLH_AUTH_TOKEN_FILE, FLH_AUTH_SESSION_TTL and FLH_AUTH_COOKIE_SECURE through
// getenv (os.Getenv in the server). Errors never contain a secret.
func LoadAuthConfig(getenv func(string) string) (AuthConfig, error) {
	cfg := AuthConfig{Mode: AuthOff, SessionTTL: defaultSessionTTL, CookieSecure: "auto"}
	switch mode := strings.TrimSpace(getenv("FLH_AUTH_MODE")); mode {
	case "", string(AuthOff):
		for _, k := range []string{"FLH_AUTH_PASSWORD_FILE", "FLH_AUTH_TOKEN_FILE", "FLH_AUTH_SESSION_TTL", "FLH_AUTH_COOKIE_SECURE", "FLH_AUTH_TRUSTED_PROXIES"} {
			if strings.TrimSpace(getenv(k)) != "" {
				return AuthConfig{}, fmt.Errorf("%s is set but FLH_AUTH_MODE is off; set FLH_AUTH_MODE=session or unset it", k)
			}
		}
		return cfg, nil
	case string(AuthSession):
		cfg.Mode = AuthSession
	default:
		return AuthConfig{}, fmt.Errorf("unknown FLH_AUTH_MODE %q (want off or session)", mode)
	}
	pw, err := readSecretFile(getenv("FLH_AUTH_PASSWORD_FILE"), "FLH_AUTH_PASSWORD_FILE")
	if err != nil {
		return AuthConfig{}, err
	}
	if len([]rune(pw)) < minPasswordRunes {
		return AuthConfig{}, fmt.Errorf("FLH_AUTH_PASSWORD_FILE: the password must have at least %d characters", minPasswordRunes)
	}
	sum := sha256.Sum256([]byte(pw))
	cfg.passwordHash = sum[:]
	if p := strings.TrimSpace(getenv("FLH_AUTH_TOKEN_FILE")); p != "" {
		tok, err := readSecretFile(p, "FLH_AUTH_TOKEN_FILE")
		if err != nil {
			return AuthConfig{}, err
		}
		if len(tok) < minTokenBytes || strings.ContainsAny(tok, " \t") {
			return AuthConfig{}, fmt.Errorf("FLH_AUTH_TOKEN_FILE: the token must be at least %d characters without spaces", minTokenBytes)
		}
		ts := sha256.Sum256([]byte(tok))
		cfg.tokenHash = ts[:]
	}
	if v := strings.TrimSpace(getenv("FLH_AUTH_SESSION_TTL")); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < time.Minute || d > maxSessionTTL {
			return AuthConfig{}, errors.New("FLH_AUTH_SESSION_TTL must be a duration between 1m and 720h")
		}
		cfg.SessionTTL = d
	}
	switch v := strings.TrimSpace(getenv("FLH_AUTH_COOKIE_SECURE")); v {
	case "", "auto":
	case "always":
		cfg.CookieSecure = "always"
	default:
		return AuthConfig{}, errors.New("FLH_AUTH_COOKIE_SECURE must be auto or always")
	}
	proxies, err := parseTrustedProxies(getenv("FLH_AUTH_TRUSTED_PROXIES"))
	if err != nil {
		return AuthConfig{}, err
	}
	cfg.TrustedProxies = proxies
	return cfg, nil
}

// parseTrustedProxies reads a comma-separated list of IP addresses and CIDR
// prefixes, e.g. "127.0.0.1, 172.16.0.0/12".
func parseTrustedProxies(v string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, f := range strings.Split(v, ",") {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		var p netip.Prefix
		var err error
		if strings.Contains(f, "/") {
			p, err = netip.ParsePrefix(f)
		} else {
			var a netip.Addr
			a, err = netip.ParseAddr(f)
			if err == nil {
				p = netip.PrefixFrom(a, a.BitLen())
			}
		}
		if err != nil {
			return nil, fmt.Errorf("FLH_AUTH_TRUSTED_PROXIES: %q is not an IP address or CIDR prefix", f)
		}
		out = append(out, p.Masked())
	}
	return out, nil
}

// readSecretFile returns the file's content without its trailing newline. The
// file must be a regular file that group and others cannot read.
func readSecretFile(path, name string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", fmt.Errorf("%s is required when FLH_AUTH_MODE=session", name)
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("%s: cannot read the file", name)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%s: not a regular file", name)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s: the file must not be readable by group or others (chmod 600)", name)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("%s: cannot read the file", name)
	}
	return strings.TrimRight(string(b), "\r\n"), nil
}

// WithAuth wires the access gate. Without this option (tests, the public demo)
// Routes() is unchanged.
func WithAuth(cfg AuthConfig) HandlerOption {
	return func(handler *Handler) {
		if cfg.Mode == AuthSession {
			handler.auth = newAuthGate(cfg, time.Now, rand.Read)
		}
	}
}

type authGate struct {
	cfg  AuthConfig
	now  func() time.Time
	rand func([]byte) (int, error)

	mu       sync.Mutex
	sessions map[[32]byte]time.Time // sha256(session id) -> absolute expiry
	failures map[string][]time.Time // client key -> failed sign-ins inside the window (at most loginFailures)
}

func newAuthGate(cfg AuthConfig, now func() time.Time, rnd func([]byte) (int, error)) *authGate {
	return &authGate{cfg: cfg, now: now, rand: rnd, sessions: map[[32]byte]time.Time{}, failures: map[string][]time.Time{}}
}

// trusted reports whether a is inside FLH_AUTH_TRUSTED_PROXIES.
func (g *authGate) trusted(a netip.Addr) bool {
	a = a.Unmap()
	for _, p := range g.cfg.TrustedProxies {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

func peerAddr(r *http.Request) (netip.Addr, bool) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	a, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}, false
	}
	return a.Unmap().WithZone(""), true
}

// clientKey names the client a failed sign-in is counted against. The
// connection's address, unless it is a trusted proxy: then the right-most
// X-Forwarded-For address that is not itself a trusted proxy (a client can
// prepend anything, but the proxy appends the address it saw). IPv6 clients
// are counted per /64, because one host usually owns the whole /64.
func (g *authGate) clientKey(r *http.Request) string {
	a, ok := peerAddr(r)
	if !ok {
		return "peer:" + r.RemoteAddr
	}
	if g.trusted(a) {
		hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		for i := len(hops) - 1; i >= 0; i-- {
			h, err := netip.ParseAddr(strings.TrimSpace(hops[i]))
			if err != nil {
				break // garbage from a proxy: count against the proxy itself
			}
			h = h.Unmap().WithZone("")
			if !g.trusted(h) {
				a = h
				break
			}
		}
	}
	if a.Is6() {
		p, _ := a.Prefix(64)
		return p.String()
	}
	return a.String()
}

// anonymous lists what answers without a session when the gate is on.
func (g *authGate) anonymous(r *http.Request) bool {
	switch r.URL.Path {
	case "/healthz", "/readyz", "/auth/login":
		return true
	}
	return false
}

// withAuth is the single line Routes() returns through: the request body limits
// (body_limit.go) around the mux, behind the gate when sign-in is on.
func (h *Handler) withAuth(mux *http.ServeMux) http.Handler {
	if h.auth == nil {
		return limitBodies(mux)
	}
	h.registerAuthRoutes(mux)
	next := limitBodies(mux)
	g := h.auth
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if g.anonymous(r) || g.authenticated(r) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("WWW-Authenticate", `Bearer realm="flh"`)
		writeError(w, http.StatusUnauthorized, "authentication required")
	})
}

func (h *Handler) registerAuthRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /auth/login", h.auth.handleLoginPage)
	mux.HandleFunc("POST /auth/login", h.auth.handleLogin)
	mux.HandleFunc("POST /auth/logout", h.auth.handleLogout)
	mux.HandleFunc("GET /auth/session", h.auth.handleSession)
}

func (g *authGate) authenticated(r *http.Request) bool {
	if bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		if !g.cfg.HasToken() {
			return false
		}
		sum := sha256.Sum256([]byte(strings.TrimSpace(bearer)))
		return subtle.ConstantTimeCompare(sum[:], g.cfg.tokenHash) == 1
	}
	_, ok := g.session(r)
	return ok
}

// session returns the expiry of the request's valid session and deletes an
// expired one.
func (g *authGate) session(r *http.Request) (time.Time, bool) {
	c, err := r.Cookie(AuthCookieName)
	if err != nil || c.Value == "" {
		return time.Time{}, false
	}
	key := sha256.Sum256([]byte(c.Value))
	g.mu.Lock()
	defer g.mu.Unlock()
	exp, ok := g.sessions[key]
	if !ok {
		return time.Time{}, false
	}
	if !g.now().Before(exp) {
		delete(g.sessions, key)
		return time.Time{}, false
	}
	return exp, true
}

func (g *authGate) secure(r *http.Request) bool {
	if g.cfg.CookieSecure == "always" || r.TLS != nil {
		return true
	}
	if a, ok := peerAddr(r); ok && g.trusted(a) {
		return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
	}
	return false
}

// recent drops the client's failures that left the window. Caller holds mu.
func (g *authGate) recent(key string, now time.Time) []time.Time {
	kept := g.failures[key][:0]
	for _, t := range g.failures[key] {
		if now.Sub(t) < loginWindow {
			kept = append(kept, t)
		}
	}
	if len(kept) == 0 {
		delete(g.failures, key)
		return nil
	}
	g.failures[key] = kept
	return kept
}

// throttled records nothing; it reports whether this client's window is full
// and, if so, how many seconds until its oldest failure leaves the window. It
// only spares a waiting client's request from being read: requests that arrive
// together all pass it, so the limit itself is enforced by settle.
func (g *authGate) throttled(key string) (bool, int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now() // under the lock: never earlier than a recorded failure
	return windowFull(g.recent(key, now), now)
}

func windowFull(kept []time.Time, now time.Time) (bool, int) {
	if len(kept) < loginFailures {
		return false, 0
	}
	wait := int((loginWindow - now.Sub(kept[0]) + time.Second - 1) / time.Second)
	if wait < 1 {
		wait = 1
	}
	return true, wait
}

// settle takes one compared password: under one lock it checks the client's
// window again and, if there is room, records a wrong one. When the window has
// filled in the meantime the caller must answer 429 whether the password was
// right or wrong, so a burst learns no more than serial attempts would. A right
// one clears the client's failures under the same lock. The time is read here, so a request that was slow to send its body does not
// record a failure that is already old.
func (g *authGate) settle(key string, wrong bool) (bool, int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	kept := g.recent(key, now)
	if limited, wait := windowFull(kept, now); limited {
		return true, wait
	}
	if wrong {
		if kept == nil && len(g.failures) >= maxTrackedClients {
			g.makeRoom(now)
		}
		g.failures[key] = append(kept, now)
	} else {
		delete(g.failures, key)
	}
	return false, 0
}

// makeRoom keeps the throttle under maxTrackedClients: expired clients go
// first, then the client whose last failure is oldest. Caller holds mu.
func (g *authGate) makeRoom(now time.Time) {
	var oldestKey string
	var oldest time.Time
	for k := range g.failures {
		kept := g.recent(k, now)
		if kept == nil {
			continue
		}
		if last := kept[len(kept)-1]; oldestKey == "" || last.Before(oldest) {
			oldestKey, oldest = k, last
		}
	}
	if len(g.failures) >= maxTrackedClients && oldestKey != "" {
		delete(g.failures, oldestKey)
	}
}

func writeThrottled(w http.ResponseWriter, wait int) {
	w.Header().Set("Retry-After", fmt.Sprint(wait))
	writeError(w, http.StatusTooManyRequests, "too many failed sign-ins; wait a minute")
}

type loginRequest struct {
	Password string `json:"password"`
}

// handleLogin: JSON {"password": "..."} -> 204 + cookie; a form post from the
// sign-in page -> 303 to the workbench. Wrong password 401, window full 429.
func (g *authGate) handleLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	now := g.now()
	client := g.clientKey(r)
	if limited, wait := g.throttled(client); limited {
		writeThrottled(w, wait)
		return
	}
	form := strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded")
	var password string
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if form {
		if err := r.ParseForm(); err != nil {
			writeError(w, http.StatusBadRequest, "invalid sign-in request")
			return
		}
		password = r.PostForm.Get("password")
	} else {
		var req loginRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid sign-in request")
			return
		}
		password = req.Password
	}
	sum := sha256.Sum256([]byte(password))
	wrong := subtle.ConstantTimeCompare(sum[:], g.cfg.passwordHash) != 1
	if limited, wait := g.settle(client, wrong); limited {
		writeThrottled(w, wait)
		return
	}
	if wrong {
		writeError(w, http.StatusUnauthorized, "wrong password")
		return
	}
	raw := make([]byte, 32)
	if _, err := g.rand(raw); err != nil {
		writeError(w, http.StatusInternalServerError, "could not start a session")
		return
	}
	id := base64.RawURLEncoding.EncodeToString(raw)
	exp := now.Add(g.cfg.SessionTTL)
	g.mu.Lock()
	for k, e := range g.sessions { // drop expired sessions while we hold the lock
		if !now.Before(e) {
			delete(g.sessions, k)
		}
	}
	g.sessions[sha256.Sum256([]byte(id))] = exp
	g.mu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: AuthCookieName, Value: id, Path: "/", Expires: exp, MaxAge: int(g.cfg.SessionTTL / time.Second),
		HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: g.secure(r)})
	if form {
		http.Redirect(w, r, "/", http.StatusSeeOther)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleLogout ends the caller's session (if any) and clears the cookie. It is
// behind the gate, so an anonymous request gets 401 before reaching it.
func (g *authGate) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(AuthCookieName); err == nil {
		key := sha256.Sum256([]byte(c.Value))
		g.mu.Lock()
		delete(g.sessions, key)
		g.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: AuthCookieName, Value: "", Path: "/", MaxAge: -1, HttpOnly: true,
		SameSite: http.SameSiteStrictMode, Secure: g.secure(r)})
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

type sessionResponse struct {
	Authenticated bool   `json:"authenticated"`
	Method        string `json:"method"`
	ExpiresAt     string `json:"expires_at,omitempty"`
}

// handleSession says how the (already admitted) request is authenticated.
func (g *authGate) handleSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if exp, ok := g.session(r); ok {
		writeJSON(w, http.StatusOK, sessionResponse{Authenticated: true, Method: "session", ExpiresAt: exp.UTC().Format(time.RFC3339)})
		return
	}
	writeJSON(w, http.StatusOK, sessionResponse{Authenticated: true, Method: "token"})
}

// handleLoginPage is a minimal, script-free sign-in form. Relative action, so
// it works at /auth/login and /api/auth/login.
func (g *authGate) handleLoginPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
	w.Header().Set("X-Frame-Options", "DENY")
	fmt.Fprintf(w, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · French Learning Hub</title><style>body{font:16px system-ui,sans-serif;max-width:22rem;margin:4rem auto;padding:0 1rem}
label,input,button{display:block;width:100%%;box-sizing:border-box;margin:.5rem 0}input,button{padding:.6rem;font:inherit}</style></head>
<body><main><h1>Sign in</h1><p>%s</p><form method="post" action="login"><label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button type="submit">Sign in</button></form></main></body></html>
`, html.EscapeString("This private French Learning Hub needs its password."))
}
