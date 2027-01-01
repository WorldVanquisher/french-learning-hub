package obsidianexport

// FLH-159. Every test runs against an httptest fake server and temporary
// directories; none reaches a real instance or a real vault.

import (
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
)

const (
	learnerInput   = "Pourquoi dit-on « il faut que je fasse » ?"
	learnerContext = "SENTINEL-CONTEXT exercice de grammaire"
	learnerQuote   = "je suis allé à la école hier"
	learnerTitle   = "SENTINEL-TITLE mon courriel à Léa"
	learnerPrompt  = "SENTINEL-PROMPT écris à ton amie"
	learnerAttempt = "SENTINEL-ATTEMPT le lundi matin"
	echoInput      = "Comment employer le mot dont ici ?"
	vocabInput     = "SENTINEL-VOCAB-SOURCE que veut dire flâner"
	testToken      = "SENTINEL-TOKEN-0123456789abcdef0123456789"
	savedSentence  = "SENTINEL-SAVED-SENTENCE On se retrouve au café."
	savedWord      = "SENTINEL-SAVED-WORD"
)

// originals are the learner-typed texts the default export must not contain.
var originals = []string{learnerInput, learnerContext, learnerQuote, learnerTitle, learnerPrompt, learnerAttempt, echoInput, vocabInput, savedSentence, savedWord}

// secrets are fields the fake server adds that must never reach a note.
var secrets = []string{testToken, "SENTINEL-AUDIO", "SENTINEL-APIKEY", "SENTINEL-COOKIE"}

type fakeFLH struct {
	mu        sync.Mutex
	responses map[string]string
	requests  []string
	auth      []string
	weeks     int
}

func newFake(t *testing.T) (*fakeFLH, *httptest.Server) {
	t.Helper()
	f := &fakeFLH{responses: defaultResponses()}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return f, srv
}

func (f *fakeFLH) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := r.URL.Path
	if r.URL.RawQuery != "" {
		key += "?" + r.URL.RawQuery
	}
	f.requests = append(f.requests, r.Method+" "+key)
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	body, ok := f.responses[key]
	if !ok {
		http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
		return
	}
	if r.URL.Path == "/learning-week" { // the server's clock moves between runs
		f.weeks++
		body = strings.Replace(body, "GENERATED", "2026-12-02T10:00:0"+strconv.Itoa(f.weeks%10)+"Z", 1)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Set-Cookie", "flh_session=SENTINEL-COOKIE")
	_, _ = w.Write([]byte(body))
}

func defaultResponses() map[string]string {
	q := func(s string) string { return strconv.Quote(s) }
	record := func(id int, input, context, state, analysis string) string {
		return `{"entry_id":` + strconv.Itoa(id) + `,"original_input":` + q(input) + `,"original_context":` + q(context) +
			`,"entry_created_at":"2026-11-2` + strconv.Itoa(id) + `T09:00:00Z","state":"` + state + `",` + analysis + `,"audio_path":"SENTINEL-AUDIO","api_key":"SENTINEL-APIKEY"}`
	}
	none := `"analysis_id":null,"analysis_version":null,"analyzer":null,"analysis_created_at":null,"original":null,"effective":null,"feedback_id":null`
	return map[string]string{
		// Two pages, newest first.
		"/learning-records?limit=200": `{"records":[` +
			record(4, echoInput, "", "unreviewed", `"analysis_id":14,"analysis_version":1,"analyzer":"rule-based:v2","analysis_created_at":"2026-11-24T09:01:00Z","original":{"category":"grammar","explanation":"x"},"effective":{"category":"grammar","explanation":"x"},"feedback_id":null`) + `,` +
			record(3, vocabInput, "", "unanalyzed", none) + `],"next_before_entry_id":3}`,
		"/learning-records?before_entry_id=3&limit=200": `{"records":[` +
			record(2, "Une question rejetée, assez longue", "", "rejected", `"analysis_id":12,"analysis_version":1,"analyzer":"rule-based:v2","analysis_created_at":"2026-11-22T09:01:00Z","original":{"category":"other","explanation":"SENTINEL-REJECTED"},"effective":null,"feedback_id":22`) + `,` +
			record(1, learnerInput, learnerContext, "corrected", `"analysis_id":11,"analysis_version":2,"analyzer":"openai:fake","analysis_created_at":"2026-11-21T09:01:00Z","original":{"category":"vocabulary","explanation":"SENTINEL-SUPERSEDED"},"effective":{"category":"grammar","explanation":"Corrected: the subjunctive follows il faut que."},"feedback_id":21`) +
			`],"next_before_entry_id":null}`,
		"/analyses/11/effective":        `{"analysis_id":11,"entry_id":1,"version":2,"effective":{"category":"grammar","explanation":"Corrected: the subjunctive follows il faut que."},"resolution":"corrected","feedback_id":21,"effective_explanations":{"en":{"text":"Corrected: the subjunctive follows il faut que.","basis":"corrected"},"zh":{"text":"il faut que 后面用虚拟式。","basis":"outdated"}}}`,
		"/analyses/12/effective":        `{"analysis_id":12,"entry_id":2,"version":1,"effective":null,"resolution":"rejected","feedback_id":22,"effective_explanations":null}`,
		"/analyses/14/effective":        `{"analysis_id":14,"entry_id":4,"version":1,"effective":{"category":"grammar","explanation":"You asked: ` + echoInput + ` Dont replaces de."},"resolution":"unreviewed","feedback_id":null,"effective_explanations":{"en":{"text":"You asked: ` + echoInput + ` Dont replaces de.","basis":"unreviewed"},"zh":{"text":null,"basis":"unavailable"}}}`,
		"/concepts":                     `{"concepts":[{"id":7},{"id":5},{"id":6}]}`,
		"/knowledge-library/concepts/5": `{"schema_version":"knowledge_library_concept_v1","concept":{"id":5,"target":"subjonctif après il faut que","pedagogical_intent":"form","scope":"clauses with que","identity_features":{"mood":"subjunctive","aspect":"none"},"state":"active"},"supporting_units":[{"unit_id":51,"entry_id":1}]}`,
		"/knowledge-library/concepts/6": `{"schema_version":"knowledge_library_concept_v1","concept":{"id":6,"target":"SENTINEL-ORPHAN","pedagogical_intent":"x","scope":"","identity_features":{},"state":"orphaned"},"supporting_units":[]}`,
		"/knowledge-library/concepts/7": `{"schema_version":"knowledge_library_concept_v1","concept":{"id":7,"target":"flâner","pedagogical_intent":"meaning","scope":"","identity_features":{},"state":"active"},"supporting_units":[{"unit_id":71,"entry_id":3}]}`,
		"/mistake-notebook/items":       `{"items":[{"entry_id":2,"capture_id":"cap-2","saved_at":"2026-11-22T09:00:00Z","skill":"writing","source":{"type":"writing_correction","record_id":9,"item":1,"attempt":` + q(learnerAttempt) + `},"title":` + q(learnerTitle) + `,"prompt":` + q(learnerPrompt) + `,"category":"grammar","quote":` + q(learnerQuote) + `,"reference":"Je suis allé à l'école hier.","reference_origin":"generated","generator":"openai:fake","source_status":"resolved","latest_version":null,"explanation_en":"Elide the article before a vowel.","explanation_zh":"元音前要省音。","hint_en":"Look at the article.","hint_zh":"你写的是 ` + learnerAttempt + `。","record":{"original_input":` + q(learnerQuote) + `,"original_context":` + q(learnerContext) + `},"retry":{"marked":true,"since":"2026-11-23T09:00:00Z"}}]}`,
		"/vocabulary":                   `{"schema_version":"vocabulary_v1","saved":1,"items":[{"concept_id":7,"saved":true,"saved_at":"2026-11-25T09:00:00Z","first_saved_at":"2026-11-25T09:00:00Z","concept":{"id":7,"target":"flâner","pedagogical_intent":"meaning","scope":"","identity_features":{},"state":"active"},"review_units":1,"examples":[{"unit_id":71,"entry_id":3,"extraction_id":31,"extraction_version":1,"status":"current","newer_extraction":false,"term":"flâner","kind":"vocabulary","meaning":"to stroll","meanings":{"en":"to stroll","zh":"闲逛"},"sentence":"Nous flânons sur les quais.","extractor":"openai:fake","source":{"entry_id":3,"original_input":` + q(vocabInput) + `,"original_context":""}}]}]}`,
		// Phrase 6 was removed: a server lists only saved ones, and the export
		// drops any that is not saved anyway.
		"/saved-phrases": `{"schema_version":"saved_phrases_v1","rule":"phrase_key_v1","saved":2,"items":[` +
			`{"id":8,"phrase":` + q(savedWord) + `,"sentence":` + q(savedWord+" est là.") + `,"source_kind":"listening","source_id":40,"source_position":"3","source_lesson_id":12,"source_version":1,"saved":true,"saved_at":"2026-11-27T09:00:00Z","changed_at":"2026-11-28T09:00:00Z"},` +
			`{"id":6,"phrase":"SENTINEL-REMOVED","sentence":"SENTINEL-REMOVED x.","source_kind":"reading","source_id":3,"source_position":"p1","source_lesson_id":7,"source_version":2,"saved":false,"saved_at":"2026-11-26T09:00:00Z","changed_at":"2026-11-26T10:00:00Z"},` +
			`{"id":5,"phrase":"café","sentence":` + q(savedSentence) + `,"source_kind":"reading","source_id":3,"source_position":"p2","source_lesson_id":7,"source_version":2,"saved":true,"saved_at":"2026-11-26T09:00:00Z","changed_at":"2026-11-26T09:00:00Z"}]}`,
		"/starter-course": `{"pack":"flh_starter_course_v1","source":{"kind":"machine_written"},"imported":6,"total":6,"days":[` +
			`{"day":2,"level":"A1","theme_en":"Coffee","theme_zh":"咖啡馆","done":false,"reading":{"title":"SENTINEL-STARTER-TITLE","lesson_id":9,"last_activity_at":null},"listening":{"title":"t","material_id":13,"last_activity_at":null},"writing":{"title":"t","task_id":4,"last_activity_at":null}},` +
			`{"day":1,"level":"A1","theme_en":"Hello","theme_zh":"问候","done":true,"reading":{"title":"SENTINEL-STARTER-TITLE","lesson_id":7,"last_activity_at":"2026-11-26T09:00:00Z"},"listening":{"title":"t","material_id":12,"last_activity_at":null},"writing":{"title":"t","task_id":3,"last_activity_at":null}}]}`,
		"/learning-week?zone=UTC": `{"schema_version":"learning_week_v1","generated_at":"GENERATED","zone":"UTC","from":"2026-11-26","to":"2026-12-02","days":[{"day":"2026-11-26","production":1,"reviewed":2,"own_corrections":1,"provider_feedback":0}],"totals":{"production":1,"reviewed":2,"own_corrections":1,"provider_feedback":0,"distinct_exercises":1,"active_days":1,"duplicates_ignored":0},"sparse":true,"corrections":[{"skill":"writing","title":` + q(learnerTitle) + `,"version":2,"prior_version":1,"day":"2026-11-26","at":"2026-11-26T09:00:00Z","task_id":8}],"sources":{"speaking":true,"writing":true,"notebook":true}}`,
	}
}

func export(t *testing.T, base, vault string, mod ...func(*Options)) (Result, error) {
	t.Helper()
	o := Options{Vault: vault, Zone: "UTC"}
	for _, m := range mod {
		m(&o)
	}
	return Run(base, testToken, o)
}

func mustExport(t *testing.T, base, vault string, mod ...func(*Options)) Result {
	t.Helper()
	r, err := export(t, base, vault, mod...)
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	return r
}

func original(o *Options) { o.IncludeOriginal = true }

// tree reads every regular file under dir, keyed by slash path.
func tree(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Type()&fs.ModeSymlink != 0 {
			return err
		}
		b, err := os.ReadFile(p)
		rel, _ := filepath.Rel(dir, p)
		out[filepath.ToSlash(rel)] = string(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func joined(files map[string]string) string {
	keys := make([]string, 0, len(files))
	for k := range files {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		b.WriteString(k + "\n" + files[k] + "\n")
	}
	return b.String()
}

func contains(t *testing.T, name, text string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(text, w) {
			t.Errorf("%s does not contain %q:\n%s", name, w, text)
		}
	}
}

var wantFiles = []string{
	"FLH/concepts/flh-concept-5.md", "FLH/concepts/flh-concept-7.md",
	"FLH/flh-index.md", "FLH/flh-mistakes.md", "FLH/flh-saved-phrases.md", "FLH/flh-starter.md", "FLH/flh-vocabulary.md", "FLH/flh-week.md",
	"FLH/questions/flh-question-1.md", "FLH/questions/flh-question-2.md",
	"FLH/questions/flh-question-3.md", "FLH/questions/flh-question-4.md",
}

func TestExport_FourPartsWithRecordIDs(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	res := mustExport(t, srv.URL, vault)
	files := tree(t, vault)
	var got []string
	for k := range files {
		got = append(got, k)
	}
	sort.Strings(got)
	if strings.Join(got, "\n") != strings.Join(wantFiles, "\n") {
		t.Fatalf("files:\n%s", strings.Join(got, "\n"))
	}
	if len(res.Written) != len(wantFiles) || len(res.Skipped) != 0 || len(res.Stale) != 0 {
		t.Fatalf("result %+v", res)
	}
	for name, body := range files {
		contains(t, name, body, "---\ntype: ", "\nsource: FLH\n", "\nflh_ids:", "\nexport_version: flh_obsidian_v1\n", "\nincludes_original: false\n", "\n# ")
	}
	contains(t, "mistakes", files["FLH/flh-mistakes.md"], "记录 2", "cap-2", "writing_correction 9", "Je suis allé à l'école hier.", "Elide the article before a vowel.", "元音前要省音。", "[[FLH/questions/flh-question-2|", "待重练")
	contains(t, "vocabulary", files["FLH/flh-vocabulary.md"], "flâner", "闲逛", "to stroll", "Nous flânons sur les quais.", "单元 71", "[[FLH/concepts/flh-concept-7|", "[[FLH/questions/flh-question-3|")
	contains(t, "week", files["FLH/flh-week.md"], "flh_ids: []", "2026-11-26", "2026-12-02", "writing", "任务 8", "版本 2")
	q1 := files["FLH/questions/flh-question-1.md"]
	contains(t, "question 1", q1, "flh_ids: [1]", "分析 11", "人工纠正", "反馈 21", "Corrected: the subjunctive follows il faut que.", "il faut que 后面用虚拟式。", "原文已纠正前的版本", "[[FLH/concepts/flh-concept-5|", "单元 51")
	if strings.Contains(q1, "SENTINEL-SUPERSEDED") {
		t.Error("a corrected question shows the superseded explanation")
	}
	q2 := files["FLH/questions/flh-question-2.md"]
	contains(t, "question 2", q2, "人工拒绝", "反馈 22")
	if strings.Contains(q2, "SENTINEL-REJECTED") {
		t.Error("a rejected explanation was exported")
	}
	contains(t, "question 3", files["FLH/questions/flh-question-3.md"], "尚无解释")
	contains(t, "concept 5", files["FLH/concepts/flh-concept-5.md"], "flh_ids: [5]", "subjonctif après il faut que", "aspect: none", "[[FLH/questions/flh-question-1|", "单元 51")
	contains(t, "index", files["FLH/flh-index.md"], "[[FLH/flh-mistakes|", "[[FLH/flh-vocabulary|", "[[FLH/flh-week|", "[[FLH/questions/flh-question-4|", "[[FLH/concepts/flh-concept-5|")
	if strings.Contains(joined(files), "SENTINEL-ORPHAN") {
		t.Error("a Concept nothing in this export belongs to was exported")
	}
}

func TestExport_LinksOnlyPointAtExportedNotes(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	files := tree(t, vault)
	for name, body := range files {
		rest := body
		for {
			i := strings.Index(rest, "[[")
			if i < 0 {
				break
			}
			rest = rest[i+2:]
			target, _, _ := strings.Cut(rest, "|")
			if _, ok := files[target+".md"]; !ok {
				t.Errorf("%s links to %q, which this export did not write", name, target)
			}
		}
	}
}

func TestExport_DefaultLeavesOutLearnerText(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	all := joined(tree(t, vault))
	for _, s := range originals {
		if strings.Contains(all, s) {
			t.Errorf("default export contains learner text %q", s)
		}
	}
	contains(t, "question 4", tree(t, vault)["FLH/questions/flh-question-4.md"], "含学习者原文")
}

func TestExport_IncludeOriginalAddsLearnerText(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault, original)
	files := tree(t, vault)
	contains(t, "question 1", files["FLH/questions/flh-question-1.md"], "il faut que je fasse", learnerContext, "includes_original: true")
	contains(t, "question 4", files["FLH/questions/flh-question-4.md"], "You asked: "+echoInput)
	contains(t, "mistakes", files["FLH/flh-mistakes.md"], learnerQuote, learnerTitle, learnerPrompt, learnerContext, learnerAttempt)
	contains(t, "vocabulary", files["FLH/flh-vocabulary.md"], vocabInput)
	contains(t, "week", files["FLH/flh-week.md"], learnerTitle)
}

func TestExport_NeverWritesCredentialsOrAudio_OnlyGets(t *testing.T) {
	for _, mod := range []func(*Options){func(*Options) {}, original} {
		f, srv := newFake(t)
		vault := t.TempDir()
		mustExport(t, srv.URL, vault, mod)
		all := joined(tree(t, vault))
		for _, s := range append(secrets, srv.URL, "127.0.0.1") {
			if strings.Contains(all, s) {
				t.Errorf("export contains %q", s)
			}
		}
		for i, r := range f.requests {
			if !strings.HasPrefix(r, "GET ") {
				t.Errorf("non-GET request %q", r)
			}
			if f.auth[i] != "Bearer "+testToken {
				t.Errorf("request %q was sent without the token", r)
			}
		}
	}
}

func TestExport_TwiceIsByteIdentical(t *testing.T) {
	for _, mod := range []func(*Options){func(*Options) {}, original} {
		_, srv := newFake(t)
		a, b := t.TempDir(), t.TempDir()
		mustExport(t, srv.URL, a, mod)
		mustExport(t, srv.URL, b, mod)
		if joined(tree(t, a)) != joined(tree(t, b)) {
			t.Fatal("two exports of the same data differ")
		}
		before := joined(tree(t, a))
		res := mustExport(t, srv.URL, a, mod)
		if len(res.Written) != 0 || len(res.Unchanged) != len(wantFiles) || joined(tree(t, a)) != before {
			t.Fatalf("second run into the same vault: %+v", res)
		}
	}
}

func skippedPaths(r Result) string {
	var p []string
	for _, s := range r.Skipped {
		p = append(p, s.Path)
	}
	return strings.Join(p, ",")
}

func write(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestExport_KeepsHandWrittenFilesAndReportsThem(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mine := filepath.Join(vault, "FLH", "questions", "flh-question-1.md")
	week := filepath.Join(vault, "FLH", "flh-week.md")
	other := filepath.Join(vault, "FLH", "mes notes.md")
	write(t, mine, "my own note\n")
	// Quoting the marker somewhere in a note does not make it managed.
	write(t, week, "I copied this: "+markerPrefix+" sha256:00 %%\n")
	write(t, other, "keep me\n")
	res := mustExport(t, srv.URL, vault)
	if got := skippedPaths(res); got != "FLH/flh-week.md,FLH/questions/flh-question-1.md" {
		t.Fatalf("skipped %q", got)
	}
	if read(t, mine) != "my own note\n" || !strings.HasPrefix(read(t, week), "I copied this") || read(t, other) != "keep me\n" {
		t.Fatal("a hand-written file changed")
	}
	if len(res.Stale) != 0 {
		t.Fatalf("a hand-written file reported as stale: %+v", res.Stale)
	}
	// No note links to a name that now belongs to a hand-written file.
	for name, body := range tree(t, vault) {
		if strings.Contains(body, "[[FLH/questions/flh-question-1|") || strings.Contains(body, "[[FLH/flh-week|") {
			t.Errorf("%s links to a file this export did not write", name)
		}
	}
}

func TestExport_KeepsHandEditedNotes(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	p := filepath.Join(vault, "FLH", "flh-mistakes.md")
	edited := read(t, p) + "\nmy annotation\n"
	write(t, p, edited)
	res := mustExport(t, srv.URL, vault)
	if skippedPaths(res) != "FLH/flh-mistakes.md" || read(t, p) != edited {
		t.Fatalf("an edited note was replaced: %+v", res)
	}
}

func TestExport_ReplacesUnchangedNotesAndReportsStaleOnes(t *testing.T) {
	f, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault, original)
	// Concept 5 loses its support: its note becomes stale and stays.
	f.mu.Lock()
	f.responses["/knowledge-library/concepts/5"] = strings.Replace(f.responses["/knowledge-library/concepts/5"], `[{"unit_id":51,"entry_id":1}]`, `[]`, 1)
	f.mu.Unlock()
	res := mustExport(t, srv.URL, vault)
	if len(res.Stale) != 1 || res.Stale[0].Path != "FLH/concepts/flh-concept-5.md" || !res.Stale[0].IncludesOriginal {
		t.Fatalf("stale %+v", res.Stale)
	}
	files := tree(t, vault)
	if _, ok := files["FLH/concepts/flh-concept-5.md"]; !ok {
		t.Fatal("a stale note was deleted")
	}
	// The rewritten notes dropped the originals of the earlier run.
	if strings.Contains(files["FLH/questions/flh-question-1.md"], "il faut que je fasse") {
		t.Fatal("a rewritten note kept the original")
	}
	for name := range files {
		if strings.HasSuffix(name, ".tmp") {
			t.Errorf("temporary file left: %s", name)
		}
	}
}

func TestExport_RefusesUnsafeVaultPaths(t *testing.T) {
	_, srv := newFake(t)
	outside := t.TempDir()
	check := func(name, vault string) {
		t.Helper()
		if _, err := export(t, srv.URL, vault); !errors.Is(err, ErrUnsafePath) {
			t.Errorf("%s: error %v, want ErrUnsafePath", name, err)
		}
		if got := tree(t, outside); len(got) != 0 {
			t.Errorf("%s: wrote outside the managed folder: %v", name, got)
		}
	}
	base := t.TempDir()
	if err := os.Mkdir(filepath.Join(base, "v"), 0o700); err != nil {
		t.Fatal(err)
	}
	check("empty", "")
	check("dot-dot", base+"/v/../v")
	check("missing vault", filepath.Join(base, "absent"))
	write(t, filepath.Join(base, "file"), "x")
	check("vault is a file", filepath.Join(base, "file"))
	link := filepath.Join(base, "link")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	check("vault is a symlink", link)
	check("vault is a symlink, trailing slash", link+"/")
	for _, rel := range []string{"FLH", "FLH/questions", "FLH/concepts", "FLH/flh-week.md", "FLH/questions/flh-question-1.md"} {
		vault := t.TempDir()
		p := filepath.Join(vault, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		target := outside
		if strings.HasSuffix(rel, ".md") {
			target = filepath.Join(outside, "planted.md") // dangling
		}
		if err := os.Symlink(target, p); err != nil {
			t.Fatal(err)
		}
		check(rel+" is a symlink", vault)
		if got := tree(t, vault); len(got) != 0 {
			t.Errorf("%s: files were written before refusing: %v", rel, got)
		}
	}
}

func TestExport_ServerFailuresWriteNothing(t *testing.T) {
	for name, breakIt := range map[string]func(map[string]string){
		"missing route":   func(r map[string]string) { delete(r, "/learning-week?zone=UTC") },
		"not JSON":        func(r map[string]string) { r["/vocabulary"] = "<html>sign in</html>" },
		"another service": func(r map[string]string) { r["/mistake-notebook/items"] = `{"ok":true}` },
		"cut off":         func(r map[string]string) { r["/concepts"] = `{"concepts":[` },
		"cursor not falling": func(r map[string]string) {
			r["/learning-records?before_entry_id=3&limit=200"] = `{"records":[],"next_before_entry_id":3}`
		},
	} {
		f, srv := newFake(t)
		breakIt(f.responses)
		vault := t.TempDir()
		_, err := export(t, srv.URL, vault)
		if err == nil {
			t.Errorf("%s: no error", name)
		} else if strings.Contains(err.Error(), testToken) {
			t.Errorf("%s: the error names the token", name)
		}
		if entries, _ := os.ReadDir(vault); len(entries) != 0 {
			t.Errorf("%s: the vault changed", name)
		}
	}
}

func TestExport_FollowsNoRedirect(t *testing.T) {
	_, target := newFake(t)
	var hits int
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		http.Redirect(w, r, target.URL+r.URL.RequestURI(), http.StatusFound)
	}))
	defer redirect.Close()
	for _, token := range []string{"", testToken} {
		vault := t.TempDir()
		if _, err := Run(redirect.URL, token, Options{Vault: vault, Zone: "UTC"}); err == nil || !strings.Contains(err.Error(), "302") {
			t.Errorf("redirect followed: %v", err)
		}
	}
	if hits != 2 {
		t.Errorf("%d requests", hits)
	}
}

func inviteRoot(t *testing.T, rel, body string) string {
	t.Helper()
	root := t.TempDir()
	write(t, filepath.Join(root, ".flh-invite-root"), "# ledger\n")
	write(t, filepath.Join(root, filepath.FromSlash(rel), "instance.json"), body)
	return root
}

func meta(port int, host string) string {
	return `{"format":"flh-invite-instance/v1","name":"ami","port":` + strconv.Itoa(port) + `,"host":"` + host + `"}`
}

func TestExport_RefusesInvitedInstancesAndRemoteServers(t *testing.T) {
	f, srv := newFake(t)
	port, err := strconv.Atoi(srv.URL[strings.LastIndex(srv.URL, ":")+1:])
	if err != nil {
		t.Fatal(err)
	}
	refused := func(name, base string, mod func(*Options)) {
		t.Helper()
		vault := t.TempDir()
		if _, err := export(t, base, vault, mod); !errors.Is(err, ErrRefusedServer) {
			t.Errorf("%s: error %v, want ErrRefusedServer", name, err)
		}
		if entries, _ := os.ReadDir(vault); len(entries) != 0 {
			t.Errorf("%s: the vault changed", name)
		}
	}
	none := func(*Options) {}
	remote := func(o *Options) { o.AllowRemote = true }
	roots := func(r ...string) func(*Options) {
		return func(o *Options) { o.InviteRoots, o.AllowRemote = r, true }
	}
	refused("not loopback", "http://192.0.2.10:8080", none)
	refused("not loopback name", "https://flh.example.org", none)
	refused("unspecified address", "http://0.0.0.0:8080", none)
	refused("name that looks local", "http://127.0.0.1.example.org:8080", none)
	refused("invite port range, first", "http://127.0.0.1:18201", remote)
	refused("invite port range, last", "http://localhost:18299", remote)
	refused("instance port", srv.URL, roots(inviteRoot(t, "ami", meta(port, "ami.example.org"))))
	refused("removed instance port", srv.URL, roots(inviteRoot(t, "removed/ami-20261101T000000Z", meta(port, "ami.example.org"))))
	refused("instance host", "https://Ami.Example.org./", roots(inviteRoot(t, "ami", meta(19000, "ami.example.org"))))
	refused("unreadable instance", srv.URL, roots(inviteRoot(t, "ami", "{")))
	refused("unknown instance format", srv.URL, roots(inviteRoot(t, "ami", `{"format":"v9","port":1,"host":"a.b"}`)))
	refused("credentials in the URL", "http://user:pw@127.0.0.1:8080", none)
	refused("not http", "file:///tmp", none)
	if len(f.requests) != 0 {
		t.Fatalf("a refused server was asked: %v", f.requests)
	}
	// An invite root about other instances, or an absent one, does not refuse.
	mustExport(t, srv.URL, t.TempDir(), func(o *Options) {
		o.InviteRoots = []string{inviteRoot(t, "ami", meta(19000, "ami.example.org")), filepath.Join(t.TempDir(), "absent")}
	})
}

func TestExport_SignInRefusalIsExplained(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	_, err := Run(srv.URL, "", Options{Vault: t.TempDir(), Zone: "UTC"})
	if err == nil || !strings.Contains(err.Error(), "FRENCH_HUB_TOKEN_FILE") {
		t.Fatalf("error %v", err)
	}
}

func TestExport_ServerTextCannotAddMarkdownStructure(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/analyses/11/effective"] = strings.Replace(f.responses["/analyses/11/effective"],
		"il faut que 后面用虚拟式。", "[[Secret note]] ![](http://example.org/x.png) <img src=x> #tag\\n```dataviewjs\\n---\\n%% fin", 1)
	f.responses["/knowledge-library/concepts/5"] = strings.Replace(f.responses["/knowledge-library/concepts/5"],
		"subjonctif après il faut que", "a]] | [[b\\n---", 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	all := joined(tree(t, vault))
	for _, bad := range []string{"[[Secret", "![](", "<img", " #tag", "```", "\n%% fin", "[[b"} {
		if strings.Contains(all, bad) {
			t.Errorf("export contains active markdown %q", bad)
		}
	}
	// The edited-file check still works on such a note.
	if res := mustExport(t, srv.URL, vault); len(res.Skipped) != 0 {
		t.Errorf("skipped %+v", res.Skipped)
	}
}

// The refused port range is the invite tool's default; they must not drift.
func TestInvitePortRangeMatchesTheInviteTool(t *testing.T) {
	want := `DEFAULT_PORTS = "` + strconv.Itoa(invitePortFirst) + "-" + strconv.Itoa(invitePortLast) + `"`
	src := read(t, filepath.Join("..", "..", "scripts", "invite", "flh_invite.py"))
	if !strings.Contains(src, want) || !strings.Contains(src, `FORMAT = "`+inviteFormat+`"`) {
		t.Fatalf("scripts/invite/flh_invite.py no longer has %s or FORMAT %s", want, inviteFormat)
	}
}

// An extraction's example sentence is often cut out of the learner's own
// question: a part of the learner's text is learner text too.
func TestExport_ExampleSentenceCutFromTheQuestionIsLeftOut(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/vocabulary"] = strings.Replace(f.responses["/vocabulary"], "Nous flânons sur les quais.", "VOCAB-SOURCE que veut dire", 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	note := tree(t, vault)["FLH/flh-vocabulary.md"]
	if strings.Contains(note, "VOCAB-SOURCE que veut dire") {
		t.Errorf("a part of the learner's question was exported:\n%s", note)
	}
	contains(t, "vocabulary", note, "含学习者原文")
	vault = t.TempDir()
	mustExport(t, srv.URL, vault, original)
	contains(t, "vocabulary", tree(t, vault)["FLH/flh-vocabulary.md"], "VOCAB-SOURCE que veut dire")
}

// A quotation that drops the final mark, or an example wrapped in guillemets,
// is still the learner's sentence.
func TestExport_LearnerSentenceWithOtherEdgeMarksIsLeftOut(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/analyses/14/effective"] = `{"analysis_id":14,"effective":{"category":"grammar","explanation":"You asked: « Comment employer le mot dont ici » Use dont."},"resolution":"unreviewed","effective_explanations":null}`
	f.responses["/vocabulary"] = strings.Replace(f.responses["/vocabulary"], "Nous flânons sur les quais.", "« VOCAB-SOURCE que veut dire »", 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	all := joined(tree(t, vault))
	for _, s := range []string{"Comment employer le mot dont ici", "VOCAB-SOURCE que veut dire"} {
		if strings.Contains(all, s) {
			t.Errorf("default export contains %q", s)
		}
	}
}

// The record text the workbench saves for a Writing or Speaking mistake holds
// the explanation on its own lines; that must not withhold the explanation.
func TestExport_ExplanationRepeatedInTheNotebookRecordIsKept(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/mistake-notebook/items"] = strings.Replace(f.responses["/mistake-notebook/items"],
		`"record":{"original_input":`+strconv.Quote(learnerQuote),
		`"record":{"original_input":`+strconv.Quote("« "+learnerQuote+" » → « ma version »\nElide the article before a vowel.\n元音前要省音。"), 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	note := tree(t, vault)["FLH/flh-mistakes.md"]
	contains(t, "mistakes", note, "Elide the article before a vowel.", "元音前要省音。")
	if strings.Contains(note, learnerQuote) {
		t.Error("the quoted words were exported")
	}
}

// A link that stays inside the vault would still write outside FLH/.
func TestExport_RefusesLinksThatStayInsideTheVault(t *testing.T) {
	_, srv := newFake(t)
	for _, rel := range []string{"FLH", "FLH/questions"} {
		vault := t.TempDir()
		for _, dir := range []string{"Notes", filepath.Dir(filepath.FromSlash(rel))} {
			if err := os.MkdirAll(filepath.Join(vault, dir), 0o700); err != nil {
				t.Fatal(err)
			}
		}
		target := "Notes"
		if rel != "FLH" {
			target = "../Notes"
		}
		if err := os.Symlink(target, filepath.Join(vault, filepath.FromSlash(rel))); err != nil {
			t.Fatal(err)
		}
		if _, err := export(t, srv.URL, vault); !errors.Is(err, ErrUnsafePath) {
			t.Errorf("%s: error %v, want ErrUnsafePath", rel, err)
		}
		if got := tree(t, vault); len(got) != 0 {
			t.Errorf("%s: files were written: %v", rel, got)
		}
	}
}

// The workbench wraps what the learner typed in a line of its own making; the
// typed words alone are learner text too.
func TestExport_TypedWordsInsideAWorkbenchLineAreLeftOut(t *testing.T) {
	for name, record := range map[string]string{
		"dictation": "Sentence: « Nous allons au marché. »\nTyped: « nou alon o marché »",
		"rewrite":   "« je suis aller » → « nou alon o marché »",
	} {
		f, srv := newFake(t)
		f.responses["/learning-records?limit=200"] = strings.Replace(f.responses["/learning-records?limit=200"], strconv.Quote(echoInput), strconv.Quote(record), 1)
		f.responses["/analyses/14/effective"] = `{"analysis_id":14,"effective":{"category":"grammar","explanation":"In nou alon o marché the verb is wrong."},"resolution":"unreviewed","effective_explanations":null}`
		vault := t.TempDir()
		mustExport(t, srv.URL, vault)
		if strings.Contains(joined(tree(t, vault)), "nou alon o marché") {
			t.Errorf("%s: default export contains the typed words", name)
		}
	}
}

// Another spelling of this machine must not skip the instance port check.
func TestExport_RefusesOtherSpellingsOfThisMachine(t *testing.T) {
	f, srv := newFake(t)
	port := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	n, err := strconv.Atoi(port)
	if err != nil {
		t.Fatal(err)
	}
	root := inviteRoot(t, "ami", meta(n, "ami.example.org"))
	vault := t.TempDir()
	_, err = export(t, "http://0.0.0.0:"+port, vault, func(o *Options) { o.AllowRemote, o.InviteRoots = true, []string{root} })
	if !errors.Is(err, ErrRefusedServer) || len(f.requests) != 0 {
		t.Fatalf("error %v, requests %v", err, f.requests)
	}
}

// Obsidian turns a bare address into a link on its own, so none is left whole,
// in server text or in the learner's.
func TestExport_BareAddressesAreNotLeftLinkable(t *testing.T) {
	const addresses = "see http://example.org/a HTTPS://example.org obsidian://open?vault=x file:///etc/hosts _www.example.org WWW.example.org mailto:a@example.org xmpp:a@example.org"
	for _, mod := range []func(*Options){func(*Options) {}, original} {
		f, srv := newFake(t)
		f.responses["/analyses/11/effective"] = strings.Replace(f.responses["/analyses/11/effective"], "il faut que 后面用虚拟式。", addresses, 1)
		f.responses["/learning-records?before_entry_id=3&limit=200"] = strings.Replace(f.responses["/learning-records?before_entry_id=3&limit=200"], learnerContext, "lis http://contexte.example.org/b", 1)
		vault := t.TempDir()
		mustExport(t, srv.URL, vault, mod)
		all := strings.ToLower(joined(tree(t, vault)))
		for _, bad := range []string{"://", "www.", "mailto:", "xmpp:"} {
			if strings.Contains(all, bad) {
				t.Errorf("export contains a linkable %q", bad)
			}
		}
		contains(t, "question 1", tree(t, vault)["FLH/questions/flh-question-1.md"], `http\[:\]//example.org/a`, `www\[.\]example.org`)
	}
}

// The command-line token is not sent over plain http to another machine. The
// address used here stays on this machine even without the refusal.
func TestExport_RefusesToSendTheTokenOverRemoteHTTP(t *testing.T) {
	f, srv := newFake(t)
	port := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	vault := t.TempDir()
	_, err := export(t, "http://0.0.0.0:"+port, vault, func(o *Options) { o.AllowRemote = true })
	if !errors.Is(err, ErrRefusedServer) || !strings.Contains(err.Error(), "unencrypted") {
		t.Errorf("error %v, want a refusal to send the token unencrypted", err)
	}
	if entries, _ := os.ReadDir(vault); len(entries) != 0 || len(f.requests) != 0 {
		t.Errorf("requests %v, %d vault entries", f.requests, len(entries))
	}
}

func TestSendsTokenInClear(t *testing.T) {
	for base, want := range map[string]bool{
		"http://flh.example.org": true, "HTTP://flh.example.org:8080": true, "https://flh.example.org": false,
		"http://127.0.0.1:8080": false, "http://localhost:8080": false, "http://[::1]:8080": false,
	} {
		server, err := checkServer(base, true, nil)
		if err != nil {
			t.Fatalf("%s: %v", base, err)
		}
		if got := server.sendsInClear(); got != want {
			t.Errorf("%s: in clear %t, want %t", base, got, want)
		}
	}
}

// A known cost of the repeat check, stated in DAILY_USE.md §17: a question that
// is nothing but a phrase of 12 characters or more also withholds the Concept
// fields that contain the phrase. A shorter phrase withholds nothing.
func TestExport_AQuestionThatIsOnlyAPhraseAlsoWithholdsTextContainingIt(t *testing.T) {
	for question, withheldTarget := range map[string]bool{"après il faut que": true, "Après il faut que ?": true, "il faut que": false} {
		f, srv := newFake(t)
		f.responses["/learning-records?limit=200"] = strings.Replace(f.responses["/learning-records?limit=200"], strconv.Quote(vocabInput), strconv.Quote(question), 1)
		vault := t.TempDir()
		mustExport(t, srv.URL, vault)
		note := tree(t, vault)["FLH/concepts/flh-concept-5.md"]
		if got := !strings.Contains(note, "subjonctif après il faut que"); got != withheldTarget {
			t.Errorf("%q: target withheld %t, want %t", question, got, withheldTarget)
		}
	}
}
