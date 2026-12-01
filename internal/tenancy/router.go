package tenancy

import (
	"errors"
	"io"
	"net/http"

	"french-learning-app/internal/storage/sqlite"
)

// Authenticator names the account of a request from its session. It must not
// take the account id from anything the client can choose (path, query, header).
type Authenticator interface {
	Authenticate(r *http.Request) (accountID string, ok bool)
}

// NewRouter serves each authenticated request with its account's own
// application. Liveness answers without a session; everything else without one
// is 401 and opens no database.
//
// The browser boundary (Host and Origin checks), TLS, rate limits and quotas
// are not part of the router; they wrap it.
func NewRouter(registry *Registry, auth Authenticator, logf func(format string, args ...any)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/healthz" {
			respond(w, http.StatusOK, `{"status":"ok"}`)
			return
		}
		id, ok := auth.Authenticate(r)
		if !ok {
			respond(w, http.StatusUnauthorized, `{"error":"authentication required"}`)
			return
		}
		lease, err := registry.Acquire(r.Context(), id)
		if err != nil {
			var refused *sqlite.MigrationRefusedError
			switch {
			case errors.Is(err, ErrNoAccount): // same body as no session
				respond(w, http.StatusUnauthorized, `{"error":"authentication required"}`)
			case errors.Is(err, ErrBusy), errors.Is(err, ErrClosed):
				w.Header().Set("Retry-After", "1")
				respond(w, http.StatusServiceUnavailable, `{"error":"the service is busy; try again"}`)
			case errors.As(err, &refused):
				// The error names the database path; neither the client nor
				// this log line gets it.
				log(logf, "account %s: migration refused (%d pending)", id, len(refused.Pending))
				respond(w, http.StatusServiceUnavailable, `{"error":"`+refused.ReadinessReason()+`"}`)
			default:
				log(logf, "account %s: cannot open: %v", id, err)
				respond(w, http.StatusInternalServerError, `{"error":"internal server error"}`)
			}
			return
		}
		defer lease.Release()
		w.Header().Set("Cache-Control", "no-store")
		lease.Handler.ServeHTTP(w, r)
	})
}

func log(logf func(string, ...any), format string, args ...any) {
	if logf != nil {
		logf(format, args...)
	}
}

func respond(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	io.WriteString(w, body+"\n")
}
