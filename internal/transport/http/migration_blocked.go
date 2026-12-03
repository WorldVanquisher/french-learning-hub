package http

import (
	"net/http"
)

// NewMigrationBlockedHandler serves a private server whose database open was
// refused by the migration gate (R6-WB-004): nothing is migrated and no
// learner route runs. Liveness stays 200 so the process is visibly alive;
// readiness and every other request answer 503 with the fixed reason, at the
// root and under WorkbenchAPIPrefix. The body never names a path or a
// migration; the server log carries the full refusal once.
func NewMigrationBlockedHandler(reason string) http.Handler {
	mux := http.NewServeMux()
	health := func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
	ready := func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready", "reason": reason})
	}
	for _, prefix := range []string{"", WorkbenchAPIPrefix} {
		mux.HandleFunc("GET "+prefix+"/healthz", health)
		mux.HandleFunc("GET "+prefix+"/readyz", ready)
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error":  "service not ready: the database has pending migrations and no verified backup (see the server log)",
			"reason": reason,
		})
	})
	return mux
}
