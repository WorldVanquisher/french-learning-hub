package starter

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"french-learning-app/internal/domain"
)

func TestEmbeddedPackIsValidAndCoversFourteenDays(t *testing.T) {
	p, err := Parse(PackJSON())
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Days) < MinDays {
		t.Fatalf("%d days, want at least %d", len(p.Days), MinDays)
	}
	if p.Source.Kind != SourceMachineAuthored || !strings.Contains(p.Source.NoticeEN, "not official exam material") ||
		!strings.Contains(p.Source.NoticeZH, "不是官方考试材料") {
		t.Fatalf("source = %+v", p.Source)
	}
	seen := map[string]bool{}
	for _, d := range p.Days {
		if len(d.ReadingSegments()) < 2 || len(d.ReadingContent().Items) < 2 {
			t.Fatalf("day %d: reading has %d paragraphs, %d items", d.Day, len(d.ReadingSegments()), len(d.ReadingContent().Items))
		}
		if len(d.ListeningSegments()) < 4 || len(d.ListeningContent().Items) < 2 {
			t.Fatalf("day %d: listening has %d lines, %d items", d.Day, len(d.ListeningSegments()), len(d.ListeningContent().Items))
		}
		for _, s := range d.ListeningSegments() {
			if s.StartSeconds != nil {
				t.Fatalf("day %d: a script line has a timestamp", d.Day)
			}
		}
		w := d.WritingTask()
		if w.Origin != domain.ReadingOriginAuthored || w.PromptID != d.WritingKey() || len(w.Requirements) == 0 {
			t.Fatalf("day %d: writing task = %+v", d.Day, w)
		}
		for _, k := range []string{d.ReadingKey(), d.ListeningKey(), d.WritingKey()} {
			if !domain.IsStarterKey(k) || seen[k] {
				t.Fatalf("day %d: key %q is not a unique starter key", d.Day, k)
			}
			seen[k] = true
		}
	}
	// Levels rise: the first day is A2 and the last is B1.
	if p.Days[0].Level != "A2" || p.Days[len(p.Days)-1].Level != "B1" {
		t.Fatalf("levels run %s..%s", p.Days[0].Level, p.Days[len(p.Days)-1].Level)
	}
}

// mutate decodes the embedded pack, changes it and re-encodes it.
func mutate(t *testing.T, change func(m map[string]any)) []byte {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(PackJSON(), &m); err != nil {
		t.Fatal(err)
	}
	change(m)
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func day(m map[string]any, i int) map[string]any { return m["days"].([]any)[i].(map[string]any) }

func part(m map[string]any, i int, name string) map[string]any {
	return day(m, i)[name].(map[string]any)
}

func TestParseRefusesBadFilesWithClearErrors(t *testing.T) {
	cases := []struct {
		name string
		raw  func(t *testing.T) []byte
		want string
	}{
		{"not json", func(*testing.T) []byte { return []byte("{days: ") }, "not valid JSON"},
		{"unknown field", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { day(m, 2)["audio_url"] = "https://example.invalid/a.mp3" })
		}, "unknown field"},
		{"wrong schema", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { m["schema_version"] = "flh_starter_course_v0" })
		}, "schema_version must be flh_starter_course_v1"},
		{"no source notice", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { m["source"].(map[string]any)["notice_zh"] = " " })
		}, "Chinese notice"},
		{"official source", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { m["source"].(map[string]any)["kind"] = "official_exam" })
		}, "must be machine_authored"},
		{"thirteen days", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { m["days"] = m["days"].([]any)[:13] })
		}, "at least 14 days, has 13"},
		{"day out of order", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { day(m, 4)["day"] = 7 })
		}, "day 5 is numbered 7"},
		{"unknown level", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { day(m, 0)["level"] = "C2" })
		}, "day 1 level"},
		{"reading evidence not in passage", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) {
				it := part(m, 2, "reading")["items"].([]any)[1].(map[string]any)
				it["evidence"].([]any)[0].(map[string]any)["excerpt"] = "une phrase absente"
			})
		}, "day 3 reading"},
		{"reading item without wrong answer", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) {
				part(m, 0, "reading")["items"].([]any)[0].(map[string]any)["wrong_answers"] = []any{}
			})
		}, "day 1 reading"},
		{"listening line with a timestamp", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) {
				part(m, 5, "listening")["lines"].([]any)[0].(map[string]any)["text"] = "00:12 Bonjour."
			})
		}, "day 6 listening"},
		{"listening without main idea", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) {
				part(m, 1, "listening")["items"].([]any)[0].(map[string]any)["kind"] = "detail"
			})
		}, "day 2 listening"},
		{"writing word range", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { part(m, 9, "writing")["word_max"] = 10 })
		}, "day 10 writing"},
		{"writing without content points", func(t *testing.T) []byte {
			return mutate(t, func(m map[string]any) { part(m, 3, "writing")["requirements"] = []any{} })
		}, "day 4 writing"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Parse(c.raw(t))
			if err == nil {
				t.Fatal("accepted a bad pack")
			}
			if !errors.Is(err, domain.ErrValidation) || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("error %q does not say %q", err, c.want)
			}
		})
	}
}

// TestStarterWordingFixesStay guards the four wording fixes of the content
// review (flh-contentfix): a real metro station, an ambiguous clock time, an
// unnamed trial period and a neighbour who contradicted day 1.
func TestStarterWordingFixesStay(t *testing.T) {
	p, err := Parse(PackJSON())
	if err != nil {
		t.Fatal(err)
	}
	all := func(d Day) string {
		var b strings.Builder
		for _, s := range d.ReadingSegments() {
			b.WriteString(s.Text + "\n")
		}
		for _, s := range d.ListeningSegments() {
			b.WriteString(s.Text + "\n")
		}
		for _, it := range d.ListeningContent().Items {
			b.WriteString(it.ExpectedAnswer + "\n" + it.RationaleEN + "\n" + it.RationaleZH + "\n")
		}
		return b.String()
	}
	for _, d := range p.Days {
		txt := all(d)
		if strings.Contains(txt, "Jarry") {
			t.Errorf("day %d names the real metro station Jarry", d.Day)
		}
		for _, bad := range []string{"avant dix heures ?", "avant dix heures."} {
			if d.Day == 10 && strings.Contains(txt, bad) {
				t.Errorf("day 10 has %q without \"du soir\"", bad)
			}
		}
	}
	if !strings.Contains(all(p.Days[2]), "Valmont") {
		t.Error("day 3 lost the invented station Valmont")
	}
	if !strings.Contains(all(p.Days[14]), "pendant votre essai au comptoir") {
		t.Error("day 15 does not say which trial")
	}
	// Day 1: Marc lives on Sofia's floor, so day 10's voisine (below her) is
	// someone else, not a contradiction.
	d1, d10 := all(p.Days[0]), all(p.Days[9])
	if strings.Contains(d1, "en dessous") || !strings.Contains(d1, "au deuxième aussi") {
		t.Error("day 1: Marc must live on the second floor too")
	}
	if !strings.Contains(d10, "juste au-dessus, au deuxième") {
		t.Error("day 10: Sofia must say she lives above, on the second floor")
	}
}
