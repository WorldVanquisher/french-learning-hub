package http

import (
	"bytes"
	"errors"
	"io"
	"net/http"

	"french-learning-app/internal/application"
)

// Request body limits. A handler may refuse a smaller body itself (several do);
// these are the outer bound that holds for every route.
const (
	// defaultBodyLimit covers every ordinary JSON request. The longest learner
	// text a route accepts is two 10,000-byte fields, six bytes each when escaped.
	defaultBodyLimit = 256 << 10
	// loginBodyLimit is above the sign-in handler's own 4 KiB.
	loginBodyLimit = 8 << 10
	// captureBodyLimit equals the capture CLI's file limit (captureclient.MaxPayloadBytes).
	captureBodyLimit = 1 << 20
	// The two large uploads keep a margin above the handler's own limit, so
	// that a slightly oversized file still gets the handler's own message.
	historyPreviewBytes     = application.HistoryPreviewMaxBytes
	historyPreviewBodyLimit = historyPreviewBytes + 64<<10
	speakingAudioBodyLimit  = maxSpeakingAudioBody + 64<<10
)

// bodyLimits names every write route of docs/validation/R6-ROUTES.json by its
// mux pattern; a test fails when a route is added without a line here. Anything
// else (reads, unknown paths) gets defaultBodyLimit.
var bodyLimits = map[string]int64{
	"POST /analyses/{id}/feedback":                         defaultBodyLimit,
	"POST /auth/login":                                     loginBodyLimit,
	"POST /auth/logout":                                    defaultBodyLimit,
	"POST /captures":                                       captureBodyLimit,
	"POST /concept-suggestion-items/{id}/confirm":          defaultBodyLimit,
	"POST /concept-suggestion-runs":                        defaultBodyLimit,
	"POST /concepts":                                       defaultBodyLimit,
	"POST /concepts/{id}/preferred-unit":                   defaultBodyLimit,
	"POST /entries":                                        defaultBodyLimit,
	"POST /entries/{id}/analysis":                          defaultBodyLimit,
	"DELETE /entries/{id}/current-extraction":              defaultBodyLimit,
	"PUT /entries/{id}/current-extraction":                 defaultBodyLimit,
	"POST /entries/{id}/extractions":                       defaultBodyLimit,
	"POST /exam/sessions":                                  defaultBodyLimit,
	"PUT /exam/sessions/{id}/answers/{position}":           defaultBodyLimit,
	"POST /exam/sessions/{id}/retries":                     defaultBodyLimit,
	"POST /exam/sessions/{id}/submit":                      defaultBodyLimit,
	"POST /knowledge-units/{id}/admission-overrides":       defaultBodyLimit,
	"POST /knowledge-units/{id}/concept-distinctions":      defaultBodyLimit,
	"POST /knowledge-units/{id}/concept-links/relation":    defaultBodyLimit,
	"POST /knowledge-units/{id}/concept-links/same":        defaultBodyLimit,
	"PUT /knowledge-units/{id}/concept-membership":         defaultBodyLimit,
	"POST /knowledge-units/{id}/concept-membership/reject": defaultBodyLimit,
	"POST /knowledge-units/{id}/invalid":                   defaultBodyLimit,
	"POST /knowledge-units/{id}/invalid/restore":           defaultBodyLimit,
	"POST /learning-history/import-preview":                historyPreviewBodyLimit,
	"POST /listening/exercises/{id}/notifications":         defaultBodyLimit,
	"POST /listening/materials":                            defaultBodyLimit,
	"POST /listening/materials/{id}/exercises":             defaultBodyLimit,
	"POST /listening/materials/{id}/restore":               defaultBodyLimit,
	"POST /listening/materials/{id}/script-update":         defaultBodyLimit,
	"POST /listening/materials/{id}/transcripts":           defaultBodyLimit,
	"POST /listening/pull":                                 defaultBodyLimit,
	"POST /listening/scripts/{script_id}":                  defaultBodyLimit,
	"PUT /mistake-notebook/items/{id}/retry":               defaultBodyLimit,
	"POST /reading/examples/{passage_id}":                  defaultBodyLimit,
	"POST /starter-course/import":                          defaultBodyLimit,
	"POST /starter-course/remove":                          defaultBodyLimit,
	"POST /reading/lessons":                                defaultBodyLimit,
	"POST /reading/lessons/{id}/exercises":                 defaultBodyLimit,
	"POST /reading/lessons/{id}/passages":                  defaultBodyLimit,
	"POST /speaking/exercises/{id}/takes":                  defaultBodyLimit,
	"POST /speaking/prompts/{prompt_id}":                   defaultBodyLimit,
	"POST /speaking/takes/{id}/transcriptions":             speakingAudioBodyLimit,
	"POST /speaking/takes/{id}/transcripts":                defaultBodyLimit,
	"POST /speaking/transcripts/{id}/feedback":             defaultBodyLimit,
	"POST /content-error-reports":                          defaultBodyLimit,
	"DELETE /vocabulary/{concept_id}":                      defaultBodyLimit,
	"PUT /vocabulary/{concept_id}":                         defaultBodyLimit,
	"POST /saved-phrases":                                  defaultBodyLimit, // the handler itself reads at most 16 KiB
	"DELETE /saved-phrases/{id}":                           defaultBodyLimit,
	"POST /writing/drafts/{id}/feedback":                   defaultBodyLimit,
	"POST /writing/prompts/{prompt_id}":                    defaultBodyLimit,
	"POST /writing/tasks":                                  defaultBodyLimit,
	"POST /writing/tasks/{id}/drafts":                      defaultBodyLimit,
}

// limitBodies refuses a request body above its route's limit with 413. A body
// that declares its length is refused unread; one without a length (chunked) is
// read up to the limit before the handler runs, so that it gets the same answer
// instead of the handler's "invalid JSON".
func limitBodies(mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body == nil || r.Body == http.NoBody {
			mux.ServeHTTP(w, r)
			return
		}
		_, pattern := mux.Handler(r)
		limit, ok := bodyLimits[pattern]
		if !ok {
			limit = defaultBodyLimit
		}
		if r.ContentLength > limit {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
			return
		}
		if r.ContentLength < 0 {
			data, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
			if err != nil {
				writeError(w, http.StatusBadRequest, "could not read the request body")
				return
			}
			if int64(len(data)) > limit {
				writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
				return
			}
			// The same request value goes on, so the route pattern the mux sets
			// stays visible to the failure log.
			r.Body = io.NopCloser(bytes.NewReader(data))
			r.ContentLength = int64(len(data))
		}
		mux.ServeHTTP(w, r)
	})
}

// writeBodyError answers a body a handler could not decode. A handler's own
// smaller limit (http.MaxBytesReader) answers 413 like the outer limit does;
// anything else is the handler's 400 message.
func writeBodyError(w http.ResponseWriter, err error, badRequest string) {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
		return
	}
	writeError(w, http.StatusBadRequest, badRequest)
}
