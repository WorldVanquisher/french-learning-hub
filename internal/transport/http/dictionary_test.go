package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"french-learning-app/internal/dictionary"
)

const dictionaryTestFile = `{"word":"rendre","pos":"verbe","meanings":["to give back"]}
{"word":"eau","pos":"nom","meanings":["water"]}
{"word":"aujourd'hui","pos":"adverbe","meanings":["today"]}
`

func dictionaryHandler(t *testing.T, path string) http.Handler {
	t.Helper()
	return NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		WithDictionary(dictionary.NewService(path, 0))).Routes()
}

func dictGet(t *testing.T, h http.Handler, target string) (int, map[string]any) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return rec.Code, body
}

func lookupURL(word string) string { return "/dictionary/lookup?word=" + url.QueryEscape(word) }

func writeDict(t *testing.T, text string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "d.jsonl")
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDictionaryRoutes_NotConfigured(t *testing.T) {
	// No option at all, and an option with an empty path, both read as disabled.
	for name, h := range map[string]http.Handler{
		"no option": NewHandler(&fakeService{}, nil, nil, nil, nil, nil, nil, nil, nil, nil).Routes(),
		"empty":     dictionaryHandler(t, ""),
	} {
		code, body := dictGet(t, h, "/dictionary/status")
		if code != http.StatusOK || body["state"] != "disabled" {
			t.Fatalf("%s status: %d %v", name, code, body)
		}
		code, body = dictGet(t, h, lookupURL("eau"))
		if code != http.StatusServiceUnavailable || body["state"] != "disabled" {
			t.Fatalf("%s lookup: %d %v", name, code, body)
		}
	}
}

func TestDictionaryRoutes_Ready(t *testing.T) {
	h := dictionaryHandler(t, writeDict(t, dictionaryTestFile))
	code, body := dictGet(t, h, "/dictionary/status")
	if code != 200 || body["state"] != "ready" || body["entries"] != float64(3) || body["format"] != "dictionary_v1" {
		t.Fatalf("status: %d %v", code, body)
	}
	code, body = dictGet(t, h, lookupURL("L’EAU"))
	entries, _ := body["entries"].([]any)
	if code != 200 || body["found"] != true || body["match"] != "after_elision" || len(entries) != 1 {
		t.Fatalf("lookup: %d %v", code, body)
	}
	code, body = dictGet(t, h, lookupURL("aujourd’hui"))
	if code != 200 || body["match"] != "exact" || body["normalized"] != "aujourd'hui" {
		t.Fatalf("apostrophe: %d %v", code, body)
	}
	// Not in the file and no rule leads to an entry: 200, found=false, empty lists (not null).
	code, body = dictGet(t, h, lookupURL("inconnus"))
	if code != 200 || body["found"] != false || body["match"] != "" {
		t.Fatalf("missing: %d %v", code, body)
	}
	if list, ok := body["entries"].([]any); !ok || len(list) != 0 {
		t.Fatalf("entries must be an empty list: %v", body["entries"])
	}
	if list, ok := body["forms"].([]any); !ok || len(list) != 0 {
		t.Fatalf("forms must be an empty list: %v", body["forms"])
	}
	// A form of an entry: match inflected, the base word and its rule named.
	code, body = dictGet(t, h, lookupURL("rendus"))
	forms, _ := body["forms"].([]any)
	if code != 200 || body["found"] != true || body["match"] != "inflected" || len(forms) != 1 {
		t.Fatalf("form: %d %v", code, body)
	}
	f, _ := forms[0].(map[string]any)
	if rules, _ := f["rules"].([]any); f["lemma"] != "rendre" || f["of"] != "rendus" || len(rules) != 1 || rules[0] != "verb_re" {
		t.Fatalf("form detail: %v", f)
	}
}

func TestDictionaryRoutes_BadInput(t *testing.T) {
	h := dictionaryHandler(t, writeDict(t, dictionaryTestFile))
	for name, target := range map[string]string{
		"missing":  "/dictionary/lookup",
		"blank":    lookupURL("   "),
		"too long": lookupURL(strings.Repeat("a", dictionary.MaxQueryRunes+1)),
	} {
		if code, _ := dictGet(t, h, target); code != http.StatusBadRequest {
			t.Errorf("%s: %d", name, code)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/dictionary/lookup?word=eau", nil))
	if rec.Code == http.StatusOK {
		t.Fatalf("a POST must not be served: %d", rec.Code)
	}
}

func TestDictionaryRoutes_BrokenFileReportsWhyAndNeverItsPath(t *testing.T) {
	path := writeDict(t, "{\"word\":\"a\",\"meanings\":[\"x\"]}\nnot json\n")
	h := dictionaryHandler(t, path)
	code, body := dictGet(t, h, "/dictionary/status")
	msg, _ := body["message"].(string)
	if code != 200 || body["state"] != "error" || !strings.Contains(msg, "line 2") || strings.Contains(msg, filepath.Dir(path)) {
		t.Fatalf("status: %d %v", code, body)
	}
	code, body = dictGet(t, h, lookupURL("a"))
	if code != http.StatusServiceUnavailable || body["state"] != "error" {
		t.Fatalf("lookup: %d %v", code, body)
	}
}

const dictionaryContextFile = `{"word":"tire","pos":"verbe","meanings":["pulls"]}
{"word":"tire","pos":"nom f.","meanings":["car (informal)"]}
`

func TestDictionaryRoutes_NounFirstAfterAnArticle(t *testing.T) {
	h := dictionaryHandler(t, writeDict(t, dictionaryContextFile))
	firstPOS := func(body map[string]any) any {
		entries, _ := body["entries"].([]any)
		if len(entries) == 0 {
			return nil
		}
		return entries[0].(map[string]any)["pos"]
	}
	code, body := dictGet(t, h, lookupURL("tire")+"&before="+url.QueryEscape("la"))
	if code != 200 || body["noun_first"] != true || firstPOS(body) != "nom f." {
		t.Fatalf("la tire: %d %v", code, body)
	}
	code, body = dictGet(t, h, lookupURL("tire")+"&before=il")
	if code != 200 || body["noun_first"] != false || firstPOS(body) != "verbe" {
		t.Fatalf("il tire: %d %v", code, body)
	}
	code, body = dictGet(t, h, lookupURL("tire"))
	if code != 200 || body["noun_first"] != false || firstPOS(body) != "verbe" {
		t.Fatalf("tire alone: %d %v", code, body)
	}
	code, _ = dictGet(t, h, lookupURL("tire")+"&before="+strings.Repeat("a", 101))
	if code != 400 {
		t.Fatalf("long before: %d", code)
	}
}

func TestDictionaryRoutes_StatusNamesTheLicenceNextToTheFile(t *testing.T) {
	p := writeDict(t, dictionaryTestFile)
	licence := "Source: Some Wiki (https://wiki.example)\nLicence: CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/\n"
	if err := os.WriteFile(filepath.Join(filepath.Dir(p), "LICENCE.txt"), []byte(licence), 0o600); err != nil {
		t.Fatal(err)
	}
	code, body := dictGet(t, dictionaryHandler(t, p), "/dictionary/status")
	if code != 200 || body["source"] != "Some Wiki" || body["licence"] != "CC BY-SA 4.0" ||
		body["licence_url"] != "https://creativecommons.org/licenses/by-sa/4.0/" {
		t.Fatalf("status: %d %v", code, body)
	}
}
