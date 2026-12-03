package clientauth

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const tok = "tok_0123456789abcdefghijklmnopqrstuvwxyz"

func file(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(p, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestTokenFromEnv(t *testing.T) {
	get := func(v string) func(string) string { return func(string) string { return v } }
	if got, err := TokenFromEnv(get("")); got != "" || err != nil {
		t.Fatalf("unset: %q %v", got, err)
	}
	if got, err := TokenFromEnv(get(file(t, tok+"\n", 0o600))); got != tok || err != nil {
		t.Fatalf("ok: %q %v", got, err)
	}
	for name, path := range map[string]string{
		"world-readable": file(t, tok, 0o644),
		"two tokens":     file(t, tok+" other", 0o600),
		"empty":          file(t, "\n", 0o600),
		"missing":        filepath.Join(t.TempDir(), "absent"),
	} {
		_, err := TokenFromEnv(get(path))
		if err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), tok) {
			t.Errorf("%s: error leaks the token: %v", name, err)
		}
	}
}

func TestClientAddsTheBearerHeaderOnly(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Header.Get("Authorization"))
	}))
	defer srv.Close()
	base := &http.Client{Timeout: 5 * time.Second}
	for _, c := range []*http.Client{Client(base, ""), Client(base, tok)} {
		resp, err := c.Get(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
	}
	if got[0] != "" || got[1] != "Bearer "+tok {
		t.Fatalf("headers: %q", got)
	}
	if base.Transport != nil || Client(base, tok).Timeout != 5*time.Second {
		t.Fatal("the base client must be left unchanged and its timeout kept")
	}
}

// R6-WB-047: the token goes only to the server the client was pointed at. A
// redirect to another host is refused instead of carrying the token there; a
// redirect on the same host still works and keeps the token.
func TestClientNeverSendsTheTokenToAnotherHost(t *testing.T) {
	var elsewhere []string
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		elsewhere = append(elsewhere, r.Header.Get("Authorization"))
	}))
	defer other.Close()
	var home []string
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		home = append(home, r.URL.Path+" "+r.Header.Get("Authorization"))
		switch r.URL.Path {
		case "/away":
			http.Redirect(w, r, other.URL+"/steal", http.StatusFound)
		case "/here":
			http.Redirect(w, r, srv.URL+"/landed", http.StatusFound)
		}
	}))
	defer srv.Close()
	c := Client(&http.Client{Timeout: 5 * time.Second}, tok)
	if resp, err := c.Get(srv.URL + "/away"); err == nil {
		resp.Body.Close()
		if resp.StatusCode != http.StatusFound {
			t.Fatalf("cross-host redirect followed: %d", resp.StatusCode)
		}
	}
	if len(elsewhere) != 0 {
		t.Fatalf("the other host was asked (Authorization %q)", elsewhere)
	}
	resp, err := c.Get(srv.URL + "/here")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if len(home) != 3 || home[2] != "/landed Bearer "+tok {
		t.Fatalf("same-host redirect: %q", home)
	}
}
