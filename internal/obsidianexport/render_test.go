package obsidianexport

import (
	"strings"
	"testing"
)

// "www." starts an address only where it does not end a word in Latin letters:
// an interjection such as "Awww." stays as the learner or the model wrote it.
// Anything else keeps being broken, an address written right after Chinese
// text included.
func TestDefang_WWWInsideALatinWordIsLeftAlone(t *testing.T) {
	for in, want := range map[string]string{
		"Awww. Trop mignon":       "Awww. Trop mignon",
		"AWWW. Trop":              "AWWW. Trop",
		"éwww. beurk":             "éwww. beurk",
		"www.example.com":         "www[.]example.com",
		"voir www.example.com":    "voir www[.]example.com",
		"_www.x":                  "_www[.]x",
		"*www.x* (WWW.x) ~www.x":  "*www[.]x* (WWW[.]x) ~www[.]x",
		"看www.example.com":        "看www[.]example.com",
		"3www.x -www.x .www.x":    "3www[.]x -www[.]x .www[.]x",
		"www.www.x":               "www[.]www[.]x",
		"Awww. www.x Awww.":       "Awww. www[.]x Awww.",
		"http://www.example.org":  "http[:]//www[.]example.org",
		"Awww: mailto:a@b.org":    "Awww: mailto[:]a@b.org",
		"Wwwww. mais xmpp:a@b.fr": "Wwwww. mais xmpp[:]a@b.fr",
	} {
		if got := defang(in); got != want {
			t.Errorf("defang(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestExport_AnInterjectionIsNotRewritten(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/analyses/11/effective"] = strings.Replace(f.responses["/analyses/11/effective"], "il faut que 后面用虚拟式。", "Awww. Trop mignon", 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	contains(t, "question 1", tree(t, vault)["FLH/questions/flh-question-1.md"], "Awww. Trop mignon")
}
