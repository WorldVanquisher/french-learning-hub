package http

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"french-learning-app/internal/dictionary"
)

// Local dictionary (private workbench; docs/DICTIONARY.md):
//
//	GET /dictionary/status       {state: disabled|ready|error, entries, message,
//	                             source, licence, licence_url}
//	GET /dictionary/lookup?word=&before= the entries for one word, and the base words a
//	                             form may come from (forms; docs/DICTIONARY.md "Word forms");
//	                             before (optional) is the word in front of it on the page:
//	                             after an article the noun readings come first (noun_first)
//
// Both are read-only. The file is read once at startup; a lookup reads memory,
// stores nothing and calls nobody. Lookup answers 400 for an empty or too long
// word and 503 (with the status) when the dictionary is not ready. Never on the
// public demo allowlist.

// DictionaryService is the transport's view of dictionary.Service.
type DictionaryService interface {
	Status() dictionary.Status
	Lookup(query string) (dictionary.Result, bool)
	LookupAfter(query, before string) (dictionary.Result, bool)
}

// WithDictionary enables the private /dictionary routes. Without it they answer
// 503 as a disabled dictionary.
func WithDictionary(service DictionaryService) HandlerOption {
	return func(handler *Handler) { handler.dictionary = service }
}

func (h *Handler) registerDictionaryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /dictionary/status", h.handleDictionaryStatus)
	mux.HandleFunc("GET /dictionary/lookup", h.handleDictionaryLookup)
}

const dictionaryVersion = "dictionary_lookup_v1"

func (h *Handler) dictionaryStatus() dictionary.Status {
	if h.dictionary == nil {
		return dictionary.Status{State: dictionary.StateDisabled}
	}
	return h.dictionary.Status()
}

func (h *Handler) handleDictionaryStatus(w http.ResponseWriter, _ *http.Request) {
	st := h.dictionaryStatus()
	writeJSON(w, http.StatusOK, map[string]any{"schema_version": dictionaryVersion, "format": dictionary.Format,
		"state": st.State, "entries": st.Entries, "message": st.Message,
		"source": st.Source, "licence": st.Licence, "licence_url": st.LicenceURL})
}

func (h *Handler) handleDictionaryLookup(w http.ResponseWriter, r *http.Request) {
	word := strings.TrimSpace(r.URL.Query().Get("word"))
	if word == "" {
		writeError(w, http.StatusBadRequest, "word is required")
		return
	}
	if utf8.RuneCountInString(word) > dictionary.MaxQueryRunes {
		writeError(w, http.StatusBadRequest, "word is too long: look up one word at a time")
		return
	}
	before := strings.TrimSpace(r.URL.Query().Get("before"))
	if utf8.RuneCountInString(before) > dictionary.MaxQueryRunes {
		writeError(w, http.StatusBadRequest, "before is too long: send the one word in front")
		return
	}
	var res dictionary.Result
	ok := false
	if h.dictionary != nil {
		res, ok = h.dictionary.LookupAfter(word, before)
	}
	if !ok {
		st := h.dictionaryStatus()
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "there is no usable dictionary file", "state": st.State, "message": st.Message})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schema_version": dictionaryVersion, "word": res.Query, "normalized": res.Normalized,
		"found": len(res.Entries) > 0, "match": string(res.Match), "entries": res.Entries, "forms": res.Forms,
		"noun_first": res.NounFirst})
}
