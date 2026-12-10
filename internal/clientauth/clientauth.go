// Package clientauth lets the command-line clients (cmd/capture,
// cmd/history-export) reach a server that runs with FLH_AUTH_MODE=session
// (R6-REL-027). It reads the bearer token from the file named by
// FRENCH_HUB_TOKEN_FILE and adds `Authorization: Bearer <token>` to every
// request. Without the variable nothing changes. The token never appears in an
// error, a log line or a flag.
package clientauth

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"runtime"
	"strings"
)

// EnvTokenFile names the client-side variable. It holds a path, never the token.
const EnvTokenFile = "FRENCH_HUB_TOKEN_FILE"

// TokenFromEnv returns the token from the file named by FRENCH_HUB_TOKEN_FILE,
// or "" when the variable is unset. The file must be a regular file that group
// and others cannot read.
func TokenFromEnv(getenv func(string) string) (string, error) {
	return tokenFromEnv(getenv, runtime.GOOS)
}

// tokenFromEnv is TokenFromEnv as on the operating system goos, which only
// words the refusal of a file whose permission bits are too open.
func tokenFromEnv(getenv func(string) string, goos string) (string, error) {
	path := strings.TrimSpace(getenv(EnvTokenFile))
	if path == "" {
		return "", nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("%s: cannot read the file", EnvTokenFile)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%s: not a regular file", EnvTokenFile)
	}
	if info.Mode().Perm()&0o077 != 0 {
		// Go on Windows derives these bits from the read-only attribute alone, so
		// every file looks readable by all and chmod cannot help.
		if goos == "windows" {
			return "", fmt.Errorf("%s: on Windows the permission bits cannot show that only you can read the file, so it is refused; run the command inside WSL, with the file in your WSL home directory, and give -url an address that can reach the server from inside WSL (a tunnel to it must be started there too)", EnvTokenFile)
		}
		return "", fmt.Errorf("%s: the file must not be readable by group or others (chmod 600)", EnvTokenFile)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("%s: cannot read the file", EnvTokenFile)
	}
	tok := strings.TrimRight(string(b), "\r\n")
	if tok == "" || strings.ContainsAny(tok, " \t\r\n") {
		return "", errors.New(EnvTokenFile + ": the file must hold one token on one line")
	}
	return tok, nil
}

// Client returns c with a transport that adds the bearer token (when token is
// not empty). c is not modified.
func Client(c *http.Client, token string) *http.Client {
	if token == "" {
		return c
	}
	out := *c
	base := c.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	out.Transport = bearer{base: base, token: token}
	// R6-WB-047: the transport adds the token to every request, including a
	// redirected one, so a redirect to another host is not followed: the
	// redirect response itself is returned (the clients report its status).
	// A redirect on the same host keeps working; an existing policy still applies.
	next := c.CheckRedirect
	out.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 0 && req.URL.Host != via[0].URL.Host {
			return http.ErrUseLastResponse
		}
		if next != nil {
			return next(req, via)
		}
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		return nil
	}
	return &out
}

type bearer struct {
	base  http.RoundTripper
	token string
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.base.RoundTrip(r)
}
