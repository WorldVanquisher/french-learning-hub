package tenancy_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/storage/sqlite"
	"french-learning-app/internal/tenancy"
	"french-learning-app/migrations"
)

func files(t *testing.T, root string) []string {
	t.Helper()
	var out []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && p != root {
			rel, _ := filepath.Rel(root, p)
			out = append(out, rel)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(out)
	return out
}

func TestAccountFilesArePrivate(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	u := h.newUser()
	seed(u, "CANARYALICE")
	dir := filepath.Join(h.root, "users", u.id)
	for _, name := range []string{"", "app.db", "app.db-wal", "app.db-shm"} {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm()&0o077 != 0 {
			t.Errorf("%q is accessible to others: %v", name, info.Mode())
		}
	}
}

func TestUnknownAndMalformedAccountsCreateNothing(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	before := files(t, h.root)
	unknown, _ := tenancy.NewAccountID()
	for _, id := range []string{unknown, "", "..", "../..", "a/../../etc/passwd", "ABCDEF0123456789ABCDEF", "short",
		strings.Repeat("a", 65), "aaaaaaaaaaaaaaaa?mode=memory", ".deleted-0123456789abcdef"} {
		if _, err := h.registry.Acquire(context.Background(), id); !errors.Is(err, tenancy.ErrNoAccount) {
			t.Errorf("Acquire(%q) = %v", id, err)
		}
		if id != unknown {
			if err := h.registry.Create(context.Background(), id); !errors.Is(err, tenancy.ErrNoAccount) {
				t.Errorf("Create(%q) = %v", id, err)
			}
		}
		if err := h.registry.Delete(id); !errors.Is(err, tenancy.ErrNoAccount) {
			t.Errorf("Delete(%q) = %v", id, err)
		}
	}
	// A session for an account that has no data answers like no session.
	if status, _ := h.signIn(unknown).do("GET", "/entries", ""); status != http.StatusUnauthorized {
		t.Errorf("session for a missing account = %d", status)
	}
	if after := files(t, h.root); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Errorf("files appeared: %v", after)
	}
}

func TestLinkedAccountDataIsRefused(t *testing.T) {
	h := newHarness(t, t.TempDir(), 4, sqlite.MigrateGate, nil)
	victim := h.newUser()
	seed(victim, "CANARYALICE")
	users := filepath.Join(h.root, "users")

	dirLink, _ := tenancy.NewAccountID()
	if err := os.Symlink(filepath.Join(users, victim.id), filepath.Join(users, dirLink)); err != nil {
		t.Fatal(err)
	}
	fileLink, _ := tenancy.NewAccountID()
	if err := os.Mkdir(filepath.Join(users, fileLink), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(users, victim.id, "app.db"), filepath.Join(users, fileLink, "app.db")); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{dirLink, fileLink} {
		if status, body := h.signIn(id).do("GET", "/entries", ""); status != http.StatusUnauthorized {
			t.Errorf("linked account = %d %s", status, body)
		}
	}
}

func TestRootWithDSNCharactersIsRefused(t *testing.T) {
	for _, name := range []string{"a?b", "a#b", "a%41b"} {
		root := filepath.Join(t.TempDir(), name)
		if err := os.Mkdir(root, 0o700); err != nil {
			t.Fatal(err)
		}
		if _, err := tenancy.NewRegistry(tenancy.Options{Root: root, MaxOpen: 1, Build: buildApp}); err == nil {
			t.Errorf("root %q accepted", name)
		}
	}
}

func TestConcurrentFirstRequestsOpenTheDatabaseOnce(t *testing.T) {
	var builds atomic.Int32
	counting := func(id string, db *sql.DB) (http.Handler, error) {
		builds.Add(1)
		time.Sleep(20 * time.Millisecond) // widen the race
		return buildApp(id, db)
	}
	root := t.TempDir()
	h := newHarness(t, root, 4, sqlite.MigrateGate, counting)
	u := h.newUser()
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	h = newHarness(t, root, 4, sqlite.MigrateGate, counting)
	u = h.signIn(u.id)
	builds.Store(0)
	var wg sync.WaitGroup
	for range 40 {
		wg.Go(func() {
			if status, body := u.do("GET", "/entries", ""); status != 200 {
				t.Errorf("GET /entries = %d %s", status, body)
			}
		})
	}
	wg.Wait()
	if builds.Load() != 1 || h.registry.OpenCount() != 1 {
		t.Fatalf("builds=%d open=%d, want 1 and 1", builds.Load(), h.registry.OpenCount())
	}
}

// Many accounts share few slots: writes survive eviction, no response ever
// carries another account's text, and the bound holds.
func TestEvictionUnderConcurrentLoad(t *testing.T) {
	const accounts, maxOpen, rounds = 12, 3, 15
	h := newHarness(t, t.TempDir(), maxOpen, sqlite.MigrateGate, nil)
	users := make([]user, accounts)
	for i := range users {
		users[i] = h.newUser()
	}
	var wg sync.WaitGroup
	var busy, peak atomic.Int32
	// retry repeats only the refusal that promises nothing happened.
	deadline := time.Now().Add(5 * time.Minute)
	retry := func(u user, method, path, body string) (int, string) {
		for {
			status, text := u.do(method, path, body)
			if n := int32(h.registry.OpenCount()); n > peak.Load() {
				peak.Store(n)
			}
			if status != http.StatusServiceUnavailable || !strings.Contains(text, "busy") || time.Now().After(deadline) {
				return status, text
			}
			busy.Add(1)
			time.Sleep(time.Millisecond)
		}
	}
	for i, u := range users {
		wg.Go(func() {
			mine := fmt.Sprintf("OWNER-%02d-END", i)
			for round := range rounds {
				body := fmt.Sprintf(`{"original_input":"%s round %d"}`, mine, round)
				if status, text := retry(u, "POST", "/entries", body); status != http.StatusCreated {
					t.Errorf("create = %d %s", status, text)
					return
				}
				status, text := retry(u, "GET", "/entries?limit=100", "")
				if status != 200 || strings.Count(text, mine) != round+1 || strings.Count(text, "OWNER-") != round+1 {
					t.Errorf("account %d round %d: status %d, own %d, all %d", i, round, status,
						strings.Count(text, mine), strings.Count(text, "OWNER-"))
					return
				}
			}
		})
	}
	wg.Wait()
	if int(peak.Load()) > maxOpen {
		t.Errorf("open databases peaked at %d, limit %d", peak.Load(), maxOpen)
	}
	t.Logf("%d accounts, %d slots, %d writes; busy refusals retried: %d; peak open %d",
		accounts, maxOpen, accounts*rounds, busy.Load(), peak.Load())
}

// gate lets a test hold one request inside an account's handler.
type gate struct {
	entered, leave chan struct{}
	open           func() // lets the held request go; safe to call twice
}

func newGate() gate {
	leave := make(chan struct{})
	return gate{entered: make(chan struct{}), leave: leave, open: sync.OnceFunc(func() { close(leave) })}
}

func gated(g gate) tenancy.Builder {
	return func(id string, db *sql.DB) (http.Handler, error) {
		app, err := buildApp(id, db)
		if err != nil {
			return nil, err
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Idempotency-Key") == "hold" {
				g.entered <- struct{}{}
				<-g.leave
			}
			app.ServeHTTP(w, r)
		}), nil
	}
}

func TestBusyWhenEverySlotIsServing(t *testing.T) {
	g := newGate()
	h := newHarness(t, t.TempDir(), 1, sqlite.MigrateGate, gated(g))
	t.Cleanup(g.open) // runs before the server closes, so a failure cannot hang
	a, b := h.newUser(), h.newUser()
	done := make(chan int, 1)
	go func() { status, _ := a.send("GET", "/entries", "", "hold"); done <- status }()
	<-g.entered
	if status, body := b.do("GET", "/entries", ""); status != http.StatusServiceUnavailable {
		t.Errorf("second account = %d %s, want 503", status, body)
	}
	if status, _ := a.do("GET", "/entries", ""); status != 200 {
		t.Errorf("the open account = %d, want 200", status)
	}
	g.open()
	if status := <-done; status != 200 {
		t.Errorf("held request = %d", status)
	}
	if status, _ := b.do("GET", "/entries", ""); status != 200 {
		t.Errorf("after release = %d", status)
	}
}

func TestDeleteWaitsRemovesEverythingAndStaysDeleted(t *testing.T) {
	g := newGate()
	h := newHarness(t, t.TempDir(), 4, sqlite.MigrateGate, gated(g))
	t.Cleanup(g.open)
	alice, bob := h.newUser(), h.newUser()
	seed(alice, "CANARYALICE")
	seed(bob, "CANARYBOB")

	held := make(chan int, 1)
	go func() {
		status, _ := alice.send("POST", "/entries", `{"original_input":"in flight"}`, "hold")
		held <- status
	}()
	<-g.entered
	deleted := make(chan error, 1)
	go func() { deleted <- h.registry.Delete(alice.id) }()

	// New requests are refused as soon as the deletion starts.
	deadline := time.Now().Add(10 * time.Second)
	for {
		if status, _ := alice.do("GET", "/entries", ""); status == http.StatusUnauthorized {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("requests still accepted during deletion")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case err := <-deleted:
		t.Fatalf("deleted under a running request: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	g.open()
	if status := <-held; status != http.StatusCreated {
		t.Errorf("running request = %d, want it to finish", status)
	}
	if err := <-deleted; err != nil {
		t.Fatal(err)
	}
	// A still valid session cannot bring the account back.
	for range 3 {
		if status, _ := alice.do("POST", "/entries", `{"original_input":"again"}`); status != http.StatusUnauthorized {
			t.Errorf("deleted account = %d", status)
		}
	}
	for _, f := range files(t, h.root) {
		if strings.Contains(f, alice.id) || strings.Contains(f, ".deleted-") {
			t.Errorf("left behind: %s", f)
			continue
		}
		raw, err := os.ReadFile(filepath.Join(h.root, f))
		if err == nil && strings.Contains(string(raw), "CANARYALICE") {
			t.Errorf("deleted text still on disk in %s", f)
		}
	}
	if status, body := bob.do("GET", "/entries/1", ""); status != 200 || !strings.Contains(body, "CANARYBOB") {
		t.Errorf("the other account = %d %s", status, body)
	}
	if err := h.registry.Delete(alice.id); !errors.Is(err, tenancy.ErrNoAccount) {
		t.Errorf("second delete = %v", err)
	}
}

func TestUnfinishedDeletionIsFinishedAtStart(t *testing.T) {
	root := t.TempDir()
	trash := filepath.Join(root, "users", ".deleted-0123456789abcdef")
	if err := os.MkdirAll(trash, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(trash, "app.db"), []byte("CANARY"), 0o600); err != nil {
		t.Fatal(err)
	}
	newHarness(t, root, 1, sqlite.MigrateGate, nil)
	if _, err := os.Stat(trash); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("unfinished deletion kept: %v", err)
	}
}

func TestOneDamagedAccountDoesNotStopTheOthers(t *testing.T) {
	root := t.TempDir()
	h := newHarness(t, root, 4, sqlite.MigrateGate, nil)
	broken, fine := h.newUser(), h.newUser()
	seed(fine, "CANARYBOB")
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "users", broken.id, "app.db")
	if err := os.WriteFile(path, []byte(strings.Repeat("not a database ", 500)), 0o600); err != nil {
		t.Fatal(err)
	}
	h = newHarness(t, root, 4, sqlite.MigrateGate, nil)
	broken, fine = h.signIn(broken.id), h.signIn(fine.id)
	for range 2 { // the failure is not cached as a success, nor left holding a slot
		status, body := broken.do("GET", "/entries", "")
		if status != http.StatusInternalServerError || strings.Contains(body, root) {
			t.Errorf("damaged account = %d %s", status, body)
		}
	}
	if status, _ := fine.do("GET", "/entries/1", ""); status != 200 {
		t.Errorf("healthy account = %d", status)
	}
	if n := h.registry.OpenCount(); n != 1 {
		t.Errorf("open = %d, want 1", n)
	}
}

// olderDatabase builds a database as the previous release left it: every
// migration but the newest, plus one learner record.
func olderDatabase(t *testing.T, path string) (newest string) {
	t.Helper()
	list, err := fs.Glob(migrations.Files, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(list)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(q string, args ...any) {
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("%v", err)
		}
	}
	exec(`CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`)
	for _, name := range list[:len(list)-1] {
		b, err := migrations.Files.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(b))
		exec(`INSERT INTO schema_migrations (name) VALUES (?)`, name)
	}
	exec(`INSERT INTO learning_entries (original_input, original_context, created_at, updated_at)
	      VALUES ('CANARYOLD', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`)
	return list[len(list)-1]
}

func applied(t *testing.T, path, name string) bool {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE name = ?`, name).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n == 1
}

// The migration gate stays per database: an account with learner data and a
// pending migration is refused until the operator allows it, and only that one.
func TestMigrationGatePerAccount(t *testing.T) {
	root := t.TempDir()
	h := newHarness(t, root, 4, sqlite.MigrateGate, nil)
	old, current := h.newUser(), h.newUser()
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "users", old.id, "app.db")
	for _, suffix := range []string{"", "-wal", "-shm"} {
		os.Remove(path + suffix)
	}
	newest := olderDatabase(t, path)

	h = newHarness(t, root, 4, sqlite.MigrateGate, nil)
	status, body := h.signIn(old.id).do("GET", "/entries", "")
	if status != http.StatusServiceUnavailable || !strings.Contains(body, sqlite.MigrationBackupRequiredReason) || strings.Contains(body, root) {
		t.Errorf("gated account = %d %s", status, body)
	}
	if status, _ := h.signIn(current.id).do("GET", "/entries", ""); status != 200 {
		t.Errorf("up to date account = %d", status)
	}
	if applied(t, path, newest) {
		t.Fatalf("%s was applied without a backup", newest)
	}
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}

	h = newHarness(t, root, 4, sqlite.MigrateApply, nil)
	if status, body := h.signIn(old.id).do("GET", "/entries/1", ""); status != 200 || !strings.Contains(body, "CANARYOLD") {
		t.Errorf("after apply = %d %s", status, body)
	}
	if !applied(t, path, newest) {
		t.Errorf("%s still pending", newest)
	}
}

func TestClosedRegistryRefuses(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	u := h.newUser()
	if err := h.registry.Close(); err != nil {
		t.Fatal(err)
	}
	if status, _ := u.do("GET", "/entries", ""); status != http.StatusServiceUnavailable {
		t.Errorf("closed registry = %d", status)
	}
	if err := h.registry.Create(context.Background(), strings.Repeat("b", 32)); !errors.Is(err, tenancy.ErrClosed) {
		t.Errorf("Create after Close = %v", err)
	}
}

func TestSessionsExpireAndRevoke(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	s := tenancy.NewSessions(time.Hour, func() time.Time { return now })
	request := func(id string) *http.Request {
		r, _ := http.NewRequest("GET", "/", nil)
		r.AddCookie(&http.Cookie{Name: tenancy.SessionCookieName, Value: id})
		return r
	}
	a, _ := s.Issue("accountaaaaaaaaaaaa")
	b, _ := s.Issue("accountbbbbbbbbbbbb")
	if got, ok := s.Authenticate(request(a)); !ok || got != "accountaaaaaaaaaaaa" {
		t.Fatalf("a = %q %v", got, ok)
	}
	s.Revoke("accountaaaaaaaaaaaa")
	if _, ok := s.Authenticate(request(a)); ok {
		t.Error("revoked session accepted")
	}
	now = now.Add(time.Hour)
	if _, ok := s.Authenticate(request(b)); ok {
		t.Error("expired session accepted")
	}
}
