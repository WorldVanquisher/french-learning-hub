package clientauth

import (
	"runtime"
	"strings"
	"testing"
)

// On Windows the permission bits Go reports say nothing about who can read a
// file (a writable file is 0666), so a token file stays refused there, and the
// message says what to do instead of naming chmod.
func TestTokenFromEnv_WindowsRefusalSaysToUseWSL(t *testing.T) {
	path := file(t, tok, 0o666)
	get := func(string) string { return path }
	got, err := tokenFromEnv(get, "windows")
	if err == nil || got != "" {
		t.Fatalf("accepted: %q %v", got, err)
	}
	for _, want := range []string{EnvTokenFile, "Windows", "permission bits", "only you can read", "inside WSL", "WSL home directory", "-url", "reach the server from inside WSL"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("windows: %q does not say %q", err, want)
		}
	}
	for _, not := range []string{"chmod", tok, path} {
		if strings.Contains(err.Error(), not) {
			t.Errorf("windows: %q contains %q", err, not)
		}
	}
	for _, goos := range []string{"linux", "darwin"} {
		_, err := tokenFromEnv(get, goos)
		if err == nil || !strings.Contains(err.Error(), "chmod 600") || strings.Contains(err.Error(), "WSL") {
			t.Errorf("%s: %v", goos, err)
		}
	}
	// TokenFromEnv asks about the system it runs on.
	_, err = TokenFromEnv(get)
	_, want := tokenFromEnv(get, runtime.GOOS)
	if err == nil || want == nil || err.Error() != want.Error() {
		t.Errorf("TokenFromEnv: %v, want %v", err, want)
	}
}
