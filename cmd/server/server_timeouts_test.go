package main

import (
	"net/http"
	"testing"
	"time"

	"french-learning-app/internal/config"
)

// A client that dribbles its headers, or keeps an idle connection open, is cut
// off even when HTTP_READ_TIMEOUT is raised for slow uploads.
func TestServerBoundsHeadersAndIdleConnections(t *testing.T) {
	cfg := config.Config{Addr: "127.0.0.1:0", ReadTimeout: 5 * time.Minute, WriteTimeout: 75 * time.Second}
	srv := newHTTPServer(cfg, http.NotFoundHandler())
	if srv.ReadHeaderTimeout != 10*time.Second || srv.IdleTimeout != 60*time.Second {
		t.Fatalf("ReadHeaderTimeout = %v, IdleTimeout = %v; want 10s and 60s", srv.ReadHeaderTimeout, srv.IdleTimeout)
	}
	if srv.Addr != cfg.Addr || srv.ReadTimeout != cfg.ReadTimeout || srv.WriteTimeout != cfg.WriteTimeout || srv.Handler == nil {
		t.Fatalf("configured values changed: %+v", srv)
	}
}
