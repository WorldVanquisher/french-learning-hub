package obsidianexport

// FLHR37 F37D-002…004: the words saved straight from a text (GET
// /saved-phrases) and the starter course days done (GET /starter-course).
// Fake server and temporary directories only.

import (
	"strings"
	"testing"
)

func TestExport_SavedPhrasesSourceAndDateWithoutLearnerText(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	files := tree(t, vault)
	note := files["FLH/flh-saved-phrases.md"]
	contains(t, "saved phrases", note, "type: flh-saved-phrases", "flh_ids: [5, 8]", "共 2 个；已移除的不列出",
		"## 收藏 5", "阅读课 7，第 2 版（文本 3），段落 p2", "收藏时间：2026-11-26T09:00:00Z", "[[FLH/flh-starter|入门课第 1 天阅读]]",
		"## 收藏 8", "听力材料 12，第 1 版（文本 40），第 3 行", "[[FLH/flh-starter|入门课第 1 天听力]]", "移除后又收藏：2026-11-28T09:00:00Z")
	if strings.Index(note, "## 收藏 5") > strings.Index(note, "## 收藏 8") {
		t.Error("phrases are not in id order")
	}
	// The phrase and its sentence are learner text: only with -include-original.
	for _, s := range []string{savedSentence, savedWord, "café", "SENTINEL-REMOVED", "收藏 6"} {
		if strings.Contains(note, s) {
			t.Errorf("default saved phrase note contains %q:\n%s", s, note)
		}
	}
	contains(t, "index", files["FLH/flh-index.md"], "[[FLH/flh-saved-phrases|直接收藏的词]]（2 个）", "[[FLH/flh-starter|入门课]]（做过 1 天）")

	with := t.TempDir()
	mustExport(t, srv.URL, with, original)
	full := tree(t, with)["FLH/flh-saved-phrases.md"]
	contains(t, "saved phrases with originals", full, "includes_original: true", "**词（学习者原文）**", "> café", "**句子（学习者原文）**", savedSentence)
	if strings.Contains(full, "SENTINEL-REMOVED") {
		t.Error("a removed phrase was exported")
	}
}

func TestExport_StarterDaysDoneByTheServerRule(t *testing.T) {
	_, srv := newFake(t)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	note := tree(t, vault)["FLH/flh-starter.md"]
	contains(t, "starter", note, "type: flh-starter", "flh_ids: [1]", "共 2 天，做过 1 天",
		"| 1 | A1 | 问候 | ✓ | 2026-11-26T09:00:00Z | — | — |", "| 2 | A1 | 咖啡馆 | — | — | — | — |")
	if strings.Index(note, "| 1 | A1") > strings.Index(note, "| 2 | A1") {
		t.Error("days are not in order")
	}
	if strings.Contains(note, "SENTINEL-STARTER-TITLE") {
		t.Error("lesson titles are not part of the starter note")
	}
}

// A saved sentence is learner text for the repeat check too: a generated text
// that repeats it is withheld by default.
func TestExport_GeneratedTextRepeatingASavedSentenceIsWithheld(t *testing.T) {
	f, srv := newFake(t)
	f.responses["/vocabulary"] = strings.Replace(f.responses["/vocabulary"], "Nous flânons sur les quais.", savedSentence, 1)
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	vocabulary := tree(t, vault)["FLH/flh-vocabulary.md"]
	if strings.Contains(vocabulary, savedSentence) || !strings.Contains(vocabulary, "含学习者原文") {
		t.Fatalf("the saved sentence came through a generated text:\n%s", vocabulary)
	}
}

func TestExport_ServerWithoutPhrasesOrStarterStillExports(t *testing.T) {
	f, srv := newFake(t)
	delete(f.responses, "/saved-phrases") // 404, as an older server answers
	delete(f.responses, "/starter-course")
	vault := t.TempDir()
	mustExport(t, srv.URL, vault)
	files := tree(t, vault)
	contains(t, "saved phrases", files["FLH/flh-saved-phrases.md"], "flh_ids: []", "这个服务器没有提供直接收藏的词")
	contains(t, "starter", files["FLH/flh-starter.md"], "flh_ids: []", "这个服务器没有提供入门课")
	contains(t, "index", files["FLH/flh-index.md"], "（0 个）", "（做过 0 天）")
}

func TestExport_PhraseOrStarterReadFailureWritesNothing(t *testing.T) {
	for _, c := range []struct{ path, body string }{
		{"/saved-phrases", `{"schema_version":"saved_phrases_v2","items":[]}`},
		{"/saved-phrases", `{"schema_version":"saved_phrases_v1"}`},
		{"/starter-course", `{"pack":"other","days":[]}`},
		{"/starter-course", `{"pack":"flh_starter_course_v1"}`},
	} {
		f, srv := newFake(t)
		f.responses[c.path] = c.body
		vault := t.TempDir()
		if _, err := export(t, srv.URL, vault); err == nil || !strings.Contains(err.Error(), c.path) {
			t.Fatalf("%s %s: error %v", c.path, c.body, err)
		}
		if files := tree(t, vault); len(files) != 0 {
			t.Fatalf("%s: wrote %v", c.path, files)
		}
	}
}
