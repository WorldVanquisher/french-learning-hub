package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"french-learning-app/internal/domain"
)

func newPhraseRepo(t *testing.T) (*SavedPhraseRepository, func(q string) int) {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "phrases.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	seedPhraseSources(t, db)
	count := func(q string) int {
		var n int
		if err := db.QueryRow(q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	return NewSavedPhraseRepository(db), count
}

// seedPhraseSources adds reading passages and listening transcripts with ids 1..10: a phrase can
// be saved only from a text that exists.
func seedPhraseSources(t *testing.T, db *sql.DB) {
	t.Helper()
	const ts = "2026-12-30T00:00:00Z"
	for _, q := range []string{
		`INSERT INTO reading_lessons (title, origin, created_at) VALUES ('t', 'learner', '` + ts + `')`,
		`INSERT INTO listening_materials (source_kind, pack_script_id, title, created_at) VALUES ('authored_script', 'test/s1', 't', '` + ts + `')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	for v := 1; v <= 10; v++ {
		if _, err := db.Exec(`INSERT INTO reading_passages (lesson_id, version, segments, created_at) VALUES (1, ?, '[]', ?)`, v, ts); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO listening_transcripts (material_id, version, segments, has_timestamps, created_at) VALUES (1, ?, '[]', 0, ?)`, v, ts); err != nil {
			t.Fatal(err)
		}
	}
}

// A phrase cannot be saved from a text that no longer exists (a starter course removed while
// its page stayed open): the save is refused with ErrSavedPhraseSourceGone and nothing is written.
func TestSavedPhrase_RefusesASourceThatIsGone(t *testing.T) {
	ctx := context.Background()
	repo, count := newPhraseRepo(t)
	for kind, sentence := range map[string]string{domain.SavedPhraseFromReading: "Il aime l'hiver.", domain.SavedPhraseFromListening: "Elle aime l'hiver."} {
		p, err := domain.NewSavedPhrase("hiver", sentence, kind, 99, "p1")
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := repo.Save(ctx, p, time.Now()); !errors.Is(err, domain.ErrSavedPhraseSourceGone) {
			t.Fatalf("%s source 99: err = %v, want ErrSavedPhraseSourceGone", kind, err)
		}
		p.SourceID = 10
		if _, changed, err := repo.Save(ctx, p, time.Now()); err != nil || !changed {
			t.Fatalf("%s source 10: changed=%v err=%v", kind, changed, err)
		}
	}
	if n := count(`SELECT COUNT(*) FROM saved_phrases WHERE source_id = 99`); n != 0 {
		t.Fatalf("%d rows written for a missing source", n)
	}
}

func mustPhrase(t *testing.T, phrase, sentence string) domain.SavedPhrase {
	t.Helper()
	p, err := domain.NewSavedPhrase(phrase, sentence, "reading", 7, "p2")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSavedPhrase_SaveRepeatRemoveSaveAgain(t *testing.T) {
	ctx := context.Background()
	repo, count := newPhraseRepo(t)
	t0 := time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC)
	sent := "On a pris un rendez-vous pour jeudi."

	p, changed, err := repo.Save(ctx, mustPhrase(t, "rendez-vous", sent), t0)
	if err != nil || !changed || !p.Saved || p.ID == 0 || p.SourcePosition != "p2" {
		t.Fatalf("first save: %+v %v %v", p, changed, err)
	}
	// the same word in the same sentence, spelled differently: no second row
	p2, changed, err := repo.Save(ctx, mustPhrase(t, "Rendez-Vous", "on a pris un  rendez-vous pour jeudi."), t0.Add(time.Minute))
	if err != nil || changed || p2.ID != p.ID {
		t.Fatalf("repeat: %+v changed=%v %v", p2, changed, err)
	}
	if n := count(`SELECT COUNT(*) FROM saved_phrases`); n != 1 {
		t.Fatalf("saved_phrases rows = %d, want 1", n)
	}
	if n := count(`SELECT COUNT(*) FROM saved_phrase_events`); n != 1 {
		t.Fatalf("events = %d, want 1 (a repeat records nothing)", n)
	}
	// the same word in another sentence is another phrase
	if o, changed, err := repo.Save(ctx, mustPhrase(t, "rendez-vous", "Le rendez-vous est annulé."), t0); err != nil || !changed || o.ID == p.ID {
		t.Fatalf("other sentence: %+v %v %v", o, changed, err)
	}

	// remove: gone from the list, still in the table, one more event
	r, changed, err := repo.Remove(ctx, p.ID, t0.Add(time.Hour))
	if err != nil || !changed || r.Saved {
		t.Fatalf("remove: %+v %v %v", r, changed, err)
	}
	list, err := repo.List(ctx)
	if err != nil || len(list) != 1 || list[0].ID == p.ID {
		t.Fatalf("list after remove: %+v %v", list, err)
	}
	if n := count(`SELECT COUNT(*) FROM saved_phrases`); n != 2 {
		t.Fatalf("a removal must keep the row: %d", n)
	}
	// a second removal changes nothing
	if _, changed, err := repo.Remove(ctx, p.ID, t0.Add(2*time.Hour)); err != nil || changed {
		t.Fatalf("second remove: changed=%v %v", changed, err)
	}
	if _, _, err := repo.Remove(ctx, 999, t0); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("unknown id: %v", err)
	}
	// saving it again brings it back under the same id
	b, changed, err := repo.Save(ctx, mustPhrase(t, "rendez-vous", sent), t0.Add(3*time.Hour))
	if err != nil || !changed || !b.Saved || b.ID != p.ID {
		t.Fatalf("save again: %+v %v %v", b, changed, err)
	}
	if n := count(`SELECT COUNT(*) FROM saved_phrase_events WHERE phrase_id = ` + "1"); n != 3 {
		t.Fatalf("events of the first phrase = %d, want 3 (saved, removed, saved)", n)
	}
}

func TestSavedPhrase_TablesAreAppendOnly(t *testing.T) {
	ctx := context.Background()
	repo, _ := newPhraseRepo(t)
	if _, _, err := repo.Save(ctx, mustPhrase(t, "hiver", "Il aime l'hiver."), time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`UPDATE saved_phrases SET phrase = 'x'`, `DELETE FROM saved_phrases`,
		`UPDATE saved_phrase_events SET saved = 0`, `DELETE FROM saved_phrase_events`,
	} {
		if _, err := repo.db.Exec(q); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Errorf("%s: want append-only abort, got %v", q, err)
		}
	}
}

func TestSavedPhrase_StoresTheSelectionAsWritten(t *testing.T) {
	ctx := context.Background()
	repo, _ := newPhraseRepo(t)
	// a curly apostrophe and a decomposed accent are kept as the learner's text (NFC) and key-folded
	p, _, err := repo.Save(ctx, mustPhrase(t, "L’été", "J'aime L’été."), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if p.Phrase != "L’été" || p.Key != "l'été" {
		t.Fatalf("phrase %q key %q", p.Phrase, p.Key)
	}
}

// The schema holds the rules itself, so a second writer (a script, a restore) cannot break them.
func TestSavedPhrase_SchemaRefusesWhatTheServiceWould(t *testing.T) {
	repo, _ := newPhraseRepo(t)
	ins := func(key, skey, kind string, id int64) error {
		_, err := repo.db.Exec(`INSERT INTO saved_phrases (phrase, phrase_key, sentence, sentence_key, source_kind, source_id, source_position, created_at)
			VALUES ('p', ?, 's', ?, ?, ?, '', 't')`, key, skey, kind, id)
		return err
	}
	if err := ins("k", "s", "reading", 1); err != nil {
		t.Fatal(err)
	}
	if err := ins("k", "s", "listening", 2); err == nil {
		t.Error("the same phrase key in the same sentence key was stored twice")
	}
	if err := ins("k", "other", "reading", 1); err != nil {
		t.Errorf("the same word in another sentence must be allowed: %v", err)
	}
	if err := ins("k2", "s", "capture", 1); err == nil {
		t.Error("an unknown source kind was stored")
	}
	if err := ins("k3", "s", "reading", 0); err == nil {
		t.Error("source id 0 was stored")
	}
	if err := ins("", "s", "reading", 1); err == nil {
		t.Error("an empty phrase key was stored")
	}
}
