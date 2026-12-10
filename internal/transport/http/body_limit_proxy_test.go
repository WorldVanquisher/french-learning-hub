package http

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"testing"
)

// The invite instances' nginx (scripts/invite/proxy) must not cut off what the
// application accepts: its body limit and in-memory buffer cover every route.
func TestInviteProxyAcceptsTheLargestRouteLimit(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "scripts", "invite", "proxy", "nginx-server.conf.template"))
	if err != nil {
		t.Fatal(err)
	}
	var largest int64
	for _, limit := range bodyLimits {
		largest = max(largest, limit)
	}
	for _, directive := range []string{"client_max_body_size", "client_body_buffer_size"} {
		found := regexp.MustCompile(`(?m)^\s*`+directive+`\s+(\d+)m;`).FindAllSubmatch(raw, -1)
		if len(found) != 1 {
			t.Fatalf("%s: %d settings in the server template, want 1 (in MiB)", directive, len(found))
		}
		mib, _ := strconv.ParseInt(string(found[0][1]), 10, 64)
		if mib<<20 < largest {
			t.Errorf("%s %dm is below the largest route limit, %d bytes", directive, mib, largest)
		}
	}
}
