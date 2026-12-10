package obsidianexport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"french-learning-app/internal/clientauth"
)

// The default --port-range of scripts/invite/flh_invite.py (DEFAULT_PORTS).
// A test keeps the two the same.
const (
	invitePortFirst = 18201
	invitePortLast  = 18299
)

const inviteFormat = "flh-invite-instance/v1"

type target struct {
	base     string
	loopback bool
}

func refused(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrRefusedServer}, args...)...)
}

func isLoopbackHost(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

func normalHost(h string) string { return strings.TrimSuffix(strings.ToLower(h), ".") }

// sendsInClear reports whether requests leave this machine unencrypted.
func (t target) sendsInClear() bool { return !t.loopback && strings.HasPrefix(t.base, "http://") }

// checkServer decides from the address and the invite roots of this machine
// whether base may be exported from. It sends nothing.
func checkServer(base string, allowRemote bool, inviteRoots []string) (target, error) {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return target{}, refused("the server URL must be an http or https URL with a host")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return target{}, refused("the server URL must not carry a user, a query or a fragment")
	}
	host := normalHost(u.Hostname())
	port := 80
	if u.Scheme == "https" {
		port = 443
	}
	if p := u.Port(); p != "" {
		if port, err = strconv.Atoi(p); err != nil {
			return target{}, refused("bad port in the server URL")
		}
	}
	loopback := isLoopbackHost(host)
	if port >= invitePortFirst && port <= invitePortLast {
		return target{}, refused("port %d is in the invited instance port range %d-%d; an invited instance's data is never exported", port, invitePortFirst, invitePortLast)
	}
	for _, root := range inviteRoots {
		if err := checkInviteRoot(root, host, port, loopback); err != nil {
			return target{}, err
		}
	}
	if !loopback && !allowRemote {
		return target{}, refused("%s is not a loopback address; pass -allow-remote-server only for your own instance", host)
	}
	return target{base: strings.TrimRight(u.String(), "/"), loopback: loopback}, nil
}

// checkInviteRoot refuses a server that matches an instance (or a removed one)
// under root. Anything it cannot read refuses too: it cannot rule that out.
func checkInviteRoot(root, host string, port int, loopback bool) error {
	if root == "" {
		return nil
	}
	for _, dir := range []string{root, filepath.Join(root, "removed")} {
		entries, err := os.ReadDir(dir)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return refused("cannot read %s, so an invited instance cannot be ruled out", dir)
		}
		for _, e := range entries {
			if !e.IsDir() && e.Type()&fs.ModeSymlink == 0 {
				continue
			}
			path := filepath.Join(dir, e.Name(), "instance.json")
			raw, err := os.ReadFile(path)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			var meta struct {
				Format string `json:"format"`
				Port   int    `json:"port"`
				Host   string `json:"host"`
			}
			if err != nil || json.Unmarshal(raw, &meta) != nil || meta.Format != inviteFormat || meta.Port == 0 || meta.Host == "" {
				return refused("cannot understand %s, so an invited instance cannot be ruled out", path)
			}
			if (loopback && meta.Port == port) || normalHost(meta.Host) == host {
				return refused("the server address belongs to the invited instance described in %s; an invited instance's data is never exported", path)
			}
		}
	}
	return nil
}

// dial opens the client's connections; a test replaces it to stand in for
// addresses that are not on this machine.
var dial = (&net.Dialer{Timeout: 10 * time.Second}).DialContext

// client follows no redirect and uses no proxy, so the data and the token go to
// the checked address only. A connection ends on this machine exactly when the
// address was checked as loopback: another spelling of it (0.0.0.0, 127.1, a
// hosts-file alias) would skip the instance port check.
func (t target) client(token string) *http.Client {
	transport := &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := dial(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		a, ok := conn.RemoteAddr().(*net.TCPAddr)
		local := ok && (a.IP.IsLoopback() || a.IP.IsUnspecified())
		if t.loopback && !local {
			conn.Close()
			return nil, refused("the name did not resolve to a loopback address")
		}
		if !t.loopback && (!ok || local) {
			conn.Close()
			return nil, refused("this address reaches this machine; name it as 127.0.0.1 or localhost")
		}
		return conn, nil
	}}
	return clientauth.Client(&http.Client{
		Timeout:       60 * time.Second,
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}, token)
}
