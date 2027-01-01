package obsidianexport

// One test for each safeguard that could be removed without any other test
// noticing. httptest servers and temporary directories only; addresses outside
// this machine are stood in for by replacing dial, so nothing is sent there.

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
)

// ---- where a connection really ends ----

type elsewhereConn struct{ net.Conn }

func (elsewhereConn) RemoteAddr() net.Addr {
	return &net.TCPAddr{IP: net.ParseIP("192.0.2.7"), Port: 80} // a documentation address
}

// route replaces dial: each listed address reaches the local test server it
// names, nothing else connects. With elsewhere, the connection reports that it
// ended on another machine.
func route(t *testing.T, elsewhere bool, to map[string]string) {
	t.Helper()
	real := dial
	t.Cleanup(func() { dial = real })
	dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
		local, ok := to[addr]
		if !ok {
			return nil, errors.New("the test has no route to " + addr)
		}
		conn, err := real(ctx, network, local)
		if err != nil || !elsewhere {
			return conn, err
		}
		return elsewhereConn{conn}, nil
	}
}

func hostPort(srv *httptest.Server) string { return strings.TrimPrefix(srv.URL, "http://") }

func refusedBeforeAnyRequest(t *testing.T, f *fakeFLH, base string, o Options, why string) {
	t.Helper()
	o.Vault, o.Zone = t.TempDir(), "UTC"
	_, err := Run(base, "", o) // no token: its own refusal over http would hide this one
	if !errors.Is(err, ErrRefusedServer) || !strings.Contains(err.Error(), why) {
		t.Errorf("%s: error %v, want a refusal saying %q", base, err, why)
	}
	if len(f.requests) != 0 {
		t.Errorf("%s: the server was asked: %v", base, f.requests)
	}
	if files := tree(t, o.Vault); len(files) != 0 {
		t.Errorf("%s: %d files written", base, len(files))
	}
}

// A name that passed as this machine but leads to another one must not be sent
// a request: the loopback checks (no -allow-remote-server) rest on that.
func TestDial_ALoopbackNameThatEndsElsewhereIsRefused(t *testing.T) {
	f, srv := newFake(t)
	route(t, true, map[string]string{"localhost:8080": hostPort(srv)})
	refusedBeforeAnyRequest(t, f, "http://localhost:8080", Options{}, "did not resolve to a loopback address")
}

// A remote spelling that ends on this machine skipped the invite port check, so
// it is refused too.
func TestDial_ARemoteNameThatEndsOnThisMachineIsRefused(t *testing.T) {
	f, srv := newFake(t)
	route(t, false, map[string]string{"flh.example.test:8080": hostPort(srv)})
	refusedBeforeAnyRequest(t, f, "http://flh.example.test:8080", Options{AllowRemote: true}, "reaches this machine")
}

// The data goes to the checked address only, whatever the environment says
// about a proxy. The export runs in a child process: net/http reads the proxy
// variables once, so they have to be set before anything else asks for them.
func TestDial_TheEnvironmentProxyIsNotUsed(t *testing.T) {
	const server, proxy = "flh.example.test:8080", "proxy.example.test:3128"
	if to := os.Getenv("FLH_TEST_PROXY_SERVER"); to != "" { // the child process
		route(t, true, map[string]string{server: to, proxy: os.Getenv("FLH_TEST_PROXY_RECORDER")})
		if _, err := Run("http://"+server, "", Options{Vault: t.TempDir(), Zone: "UTC", AllowRemote: true}); err != nil {
			t.Fatalf("export: %v", err)
		}
		return
	}
	f, srv := newFake(t)
	var proxied atomic.Int64
	recorder := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		proxied.Add(1)
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer recorder.Close()
	child := exec.Command(os.Args[0], "-test.run=^TestDial_TheEnvironmentProxyIsNotUsed$")
	child.Env = append(os.Environ(),
		"FLH_TEST_PROXY_SERVER="+hostPort(srv), "FLH_TEST_PROXY_RECORDER="+hostPort(recorder),
		"HTTP_PROXY=http://"+proxy, "http_proxy=http://"+proxy,
		"HTTPS_PROXY=http://"+proxy, "https_proxy=http://"+proxy,
		"NO_PROXY=", "no_proxy=", "REQUEST_METHOD=")
	out, err := child.CombinedOutput()
	if n := proxied.Load(); n != 0 {
		t.Errorf("the proxy received %d requests", n)
	}
	if err != nil {
		t.Errorf("the child failed: %v\n%s", err, out)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		t.Error("the server was not asked")
	}
}

// ---- a note that changes while it is being replaced ----

func TestVault_NoteChangedJustBeforeTheRenameIsKept(t *testing.T) {
	const note = "FLH/questions/flh-question-1.md"
	for name, change := range map[string]func(*testing.T, string){
		"edited": func(t *testing.T, path string) { write(t, path, "typed during the export\n") },
		"deleted": func(t *testing.T, path string) {
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
		},
	} {
		dir := t.TempDir()
		_, srv := newFake(t)
		mustExport(t, srv.URL, dir, original) // so the next run replaces the note
		v, p, notes := prepare(t, dir)
		path := filepath.Join(dir, filepath.FromSlash(note))
		var changed map[string]string
		hook(t, func(stage, file string) {
			if stage == "publish" && file == note && changed == nil {
				change(t, path)
				changed = tree(t, dir)
			}
		})
		_, err := v.apply(p, notes)
		if changed == nil || err == nil || !strings.Contains(err.Error(), "changed during the export") {
			t.Errorf("%s: changed %t, error %v", name, changed != nil, err)
		}
		files := tree(t, dir)
		now, there := files[note]
		if was, existed := changed[note]; there != existed || now != was {
			t.Errorf("%s: the note was overwritten or brought back", name)
		}
		for f := range files {
			if strings.HasSuffix(f, ".tmp") {
				t.Errorf("%s: temporary file left: %s", name, f)
			}
		}
	}
}

// ---- Concept targets and terms in every place they appear ----

// targetsAndTerm puts text into both Concepts' targets and the saved word's term.
func targetsAndTerm(f *fakeFLH, text string) {
	quoted := strconv.Quote(text)
	for key, olds := range map[string][]string{
		"/knowledge-library/concepts/5": {`"target":"subjonctif après il faut que"`},
		"/knowledge-library/concepts/7": {`"target":"flâner"`},
		"/vocabulary":                   {`"target":"flâner"`, `"term":"flâner"`},
	} {
		for _, old := range olds {
			field, _, _ := strings.Cut(old, ":")
			f.responses[key] = strings.Replace(f.responses[key], old, field+":"+quoted, 1)
		}
	}
}

// targetLines are the lines that show a target or a term, %s standing for it.
var targetLines = map[string][]string{
	"FLH/questions/flh-question-1.md": {"- [[FLH/concepts/flh-concept-5|Concept 5]]：%s（单元 51）"},
	"FLH/concepts/flh-concept-5.md":   {"- 目标：%s"},
	"FLH/flh-index.md":                {"- [[FLH/concepts/flh-concept-5|Concept 5]]：%s", "- [[FLH/concepts/flh-concept-7|Concept 7]]：%s"},
	"FLH/flh-vocabulary.md":           {"## Concept 7：%s", "- 词：%s"},
}

func checkTargetLines(t *testing.T, name, text, shown string) {
	t.Helper()
	f, srv := newFake(t)
	targetsAndTerm(f, text)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	files := tree(t, vault)
	for file, lines := range targetLines {
		got := strings.Split(files[file], "\n")
		for _, line := range lines {
			want := strings.Replace(line, "%s", shown, 1)
			if !slices.Contains(got, want) {
				t.Errorf("%s: %s has no line %q:\n%s", name, file, want, files[file])
			}
		}
	}
}

func TestExport_ATargetOrTermThatRepeatsLearnerTextIsWithheld(t *testing.T) {
	checkTargetLines(t, "learner text", learnerQuote, withheld)
}

func TestExport_ATargetOrTermCannotAddMarkdownStructure(t *testing.T) {
	checkTargetLines(t, "markdown", "[[Secret]] #tag <b>", `\[\[Secret\]\] \#tag &lt;b&gt;`)
}

// ---- the order of the server's lists ----

// severalOfEach gives every list the export sorts at least two entries.
func severalOfEach(f *fakeFLH) {
	add := func(key, after, extra string) {
		f.responses[key] = strings.Replace(f.responses[key], after, extra+after, 1)
	}
	add("/mistake-notebook/items", `{"entry_id":2,`, `{"entry_id":4,"saved_at":"2026-11-24T09:00:00Z","skill":"reading","source":{"type":"reading_question","record_id":3,"item":1},"reference":"dont","record":{}},`)
	add("/vocabulary", `{"concept_id":7,`, `{"concept_id":5,"saved_at":"2026-11-26T09:00:00Z","examples":[]},`)
	add("/vocabulary", `{"unit_id":71,`, `{"unit_id":70,"entry_id":4,"extraction_id":41,"extraction_version":1,"status":"current","term":"flâner"},`)
	add("/knowledge-library/concepts/5", `{"unit_id":51,`, `{"unit_id":52,"entry_id":4},`)
}

// reverseLists answers with the entries of those lists in the opposite order.
func reverseLists(t *testing.T, f *fakeFLH) {
	t.Helper()
	var walk func(v any)
	reversed := map[string]int{}
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for key, child := range x {
				list, ok := child.([]any)
				if ok && slices.Contains([]string{"records", "items", "examples", "supporting_units", "concepts", "days"}, key) && len(list) > 1 {
					slices.Reverse(list)
					reversed[key]++
				}
				walk(child)
			}
		case []any:
			for _, child := range x {
				walk(child)
			}
		}
	}
	for key, body := range f.responses {
		var v any
		if err := json.Unmarshal([]byte(body), &v); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		walk(v)
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		f.responses[key] = string(out)
	}
	// records twice (two pages), items three times (mistakes, saved words and
	// saved phrases), days once (the starter course; the week has one day).
	for key, n := range map[string]int{"records": 2, "items": 3, "examples": 1, "supporting_units": 1, "concepts": 1, "days": 1} {
		if reversed[key] != n {
			t.Fatalf("reversed %d lists of %s, want %d", reversed[key], key, n)
		}
	}
}

func TestExport_TheOrderOfTheServersListsDoesNotChangeTheNotes(t *testing.T) {
	for _, mod := range []func(*Options){func(*Options) {}, original} {
		var trees []map[string]string
		for _, shuffled := range []bool{false, true} {
			f, srv := newFake(t)
			severalOfEach(f)
			if shuffled {
				reverseLists(t, f)
			}
			vault := t.TempDir()
			mustExport(t, srv.URL, vault, mod)
			trees = append(trees, tree(t, vault))
		}
		if len(trees[0]) != len(trees[1]) {
			t.Errorf("%d notes against %d", len(trees[0]), len(trees[1]))
		}
		for name, body := range trees[0] {
			if trees[1][name] != body {
				t.Errorf("%s differs:\n%s\n---- reversed ----\n%s", name, body, trees[1][name])
			}
		}
	}
}

// ---- a folder swapped between its check and its opening ----

func TestVault_FolderSwappedWhileItIsOpenedIsRefused(t *testing.T) {
	for name, c := range map[string]struct{ rel, link string }{
		"FLH becomes a link to another folder of the vault": {"FLH", "Notes"},
		"a subfolder becomes another folder":                {"FLH/questions", ""},
	} {
		dir := t.TempDir()
		mkdirs(t, dir, "Notes", "FLH/questions", "FLH/concepts")
		v, p, notes := prepare(t, dir)
		path := filepath.Join(dir, filepath.FromSlash(c.rel))
		swapped := false
		hook(t, func(stage, file string) {
			if stage != "open" || file != c.rel || swapped {
				return
			}
			swapped = true
			if c.link != "" {
				swapForLink(t, dir, c.rel, c.link)
				return
			}
			if err := os.Rename(path, path+".moved"); err != nil {
				t.Fatal(err)
			}
			mkdirs(t, dir, c.rel)
		})
		_, err := v.apply(p, notes)
		if !swapped || !errors.Is(err, ErrUnsafePath) || !strings.Contains(err.Error(), "changed while it was opened") {
			t.Errorf("%s: swapped %t, error %v", name, swapped, err)
		}
		// Nothing, not even a folder, appears in what took its place.
		into := filepath.Join(dir, "Notes")
		if c.link == "" {
			into = path
		}
		if entries, err := os.ReadDir(into); err != nil || len(entries) != 0 {
			t.Errorf("%s: %d entries made in the replacement (%v)", name, len(entries), err)
		}
	}
}

// ---- a folder moved away before a note is published ----

// The folder is checked again right before the note takes its name, and before
// anything is written at all: a moved folder never holds the new note, not even
// for the instant until a later check would take it back.
func TestVault_NoteNeverAppearsInAFolderMovedBeforeItIsPublished(t *testing.T) {
	const note = "FLH/questions/flh-question-1.md"
	for _, when := range []string{"write", "half"} { // before and during the temporary file
		for _, existing := range []bool{false, true} {
			dir := t.TempDir()
			mkdirs(t, dir, "Notes", "FLH/questions")
			if existing {
				_, srv := newFake(t)
				mustExport(t, srv.URL, dir, original)
			}
			v, p, notes := prepare(t, dir)
			var current string
			swapped, published, temporary := false, false, false
			hook(t, func(stage, file string) {
				if stage == "write" {
					current = file
				}
				if current != note {
					return
				}
				switch {
				case stage == when && !swapped:
					swapped = true
					swapForLink(t, dir, "FLH/questions", "../Notes")
				case stage == "half" && swapped:
					temporary = true
				case stage == "published":
					published = true
				}
			})
			_, err := v.apply(p, notes)
			name := when + map[bool]string{false: ", new note", true: ", replaced note"}[existing]
			if !swapped || !errors.Is(err, ErrUnsafePath) {
				t.Errorf("%s: swapped %t, error %v, want ErrUnsafePath", name, swapped, err)
			}
			if published {
				t.Errorf("%s: the note appeared in the moved folder", name)
			}
			if when == "write" && temporary {
				t.Errorf("%s: a temporary file was written into the moved folder", name)
			}
		}
	}
}

// ---- a file system without hard links ----

func TestVault_WithoutHardLinksTheRunStopsAndLeavesNoPartialFile(t *testing.T) {
	for _, from := range []string{"flh-concept-5.md", "flh-week.md"} { // the first note, and a later one
		dir := t.TempDir()
		_, srv := newFake(t)
		whole := t.TempDir()
		mustExport(t, srv.URL, whole)
		want := tree(t, whole)
		real := link
		t.Cleanup(func() { link = real })
		failed := false
		link = func(d *os.Root, old, name string) error {
			if name == from {
				failed = true
				return &os.LinkError{Op: "linkat", Old: old, New: name, Err: syscall.EPERM}
			}
			return real(d, old, name)
		}
		res, err := export(t, srv.URL, dir)
		link = real
		if !failed || !errors.Is(err, syscall.EPERM) || !strings.Contains(err.Error(), "must support hard links") {
			t.Errorf("%s: error %v, want one saying hard links are needed", from, err)
		}
		files := tree(t, dir)
		if len(files) != len(res.Written) {
			t.Errorf("%s: %d files for %d written notes", from, len(files), len(res.Written))
		}
		for name, body := range files {
			if body != want[name] {
				t.Errorf("%s: %s is not a whole note", from, name)
			}
		}
		for name := range want {
			if strings.HasSuffix(name, from) {
				if _, there := files[name]; there {
					t.Errorf("%s: the note that could not be linked is there", from)
				}
			}
		}
	}
}
