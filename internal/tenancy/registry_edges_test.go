package tenancy_test

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/storage/sqlite"
	"french-learning-app/internal/tenancy"
)

func TestNewRegistryRefusesUnusableOptions(t *testing.T) {
	root := t.TempDir()
	cases := map[string]tenancy.Options{
		"no builder":     {Root: root, MaxOpen: 1},
		"zero slots":     {Root: root, MaxOpen: 0, Build: buildApp},
		"negative slots": {Root: root, MaxOpen: -1, Build: buildApp},
		"empty root":     {Root: "", MaxOpen: 1, Build: buildApp},
		"missing root":   {Root: filepath.Join(root, "absent"), MaxOpen: 1, Build: buildApp},
	}
	for name, opts := range cases {
		if reg, err := tenancy.NewRegistry(opts); err == nil {
			reg.Close()
			t.Errorf("%s: accepted", name)
		}
	}
	// None of the refusals may have created anything.
	if got := files(t, root); len(got) != 0 {
		t.Errorf("refused options left files: %v", got)
	}
}

func TestUsersDirectoryIsPrivate(t *testing.T) {
	root := t.TempDir()
	newHarness(t, root, 1, sqlite.MigrateGate, nil)
	info, err := os.Stat(filepath.Join(root, "users"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		t.Errorf("users directory is accessible to others: %v", info.Mode())
	}
}

func TestNewAccountIDShape(t *testing.T) {
	shape := regexp.MustCompile(`^[a-f0-9]{32}$`)
	seen := map[string]bool{}
	for i := 0; i < 50; i++ {
		id, err := tenancy.NewAccountID()
		if err != nil {
			t.Fatal(err)
		}
		if !shape.MatchString(id) {
			t.Fatalf("id %q is not 128 bits of lower-case hex", id)
		}
		if seen[id] {
			t.Fatalf("id %q repeated", id)
		}
		seen[id] = true
	}
}

func TestCreateOfAnExistingAccountKeepsItsData(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	u := h.newUser()
	seed(u, "CANARYALICE")
	before := files(t, h.root)
	if err := h.registry.Create(context.Background(), u.id); !errors.Is(err, tenancy.ErrAccountExists) {
		t.Fatalf("second Create = %v, want ErrAccountExists", err)
	}
	if got := files(t, h.root); strings.Join(got, ",") != strings.Join(before, ",") {
		t.Errorf("files changed: %v -> %v", before, got)
	}
	if status, body := u.do("GET", "/entries", ""); status != 200 || !strings.Contains(body, "CANARYALICE") {
		t.Errorf("data after a refused Create = %d %s", status, body)
	}
}

func TestCreateWhoseApplicationCannotBeBuiltLeavesNothing(t *testing.T) {
	var fail atomic.Bool
	fail.Store(true)
	build := func(id string, db *sql.DB) (http.Handler, error) {
		if fail.Load() {
			return nil, errors.New("wiring failed")
		}
		return buildApp(id, db)
	}
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, build)
	id, _ := tenancy.NewAccountID()
	if err := h.registry.Create(context.Background(), id); err == nil {
		t.Fatal("Create succeeded although the application could not be built")
	}
	if n := h.registry.OpenCount(); n != 0 {
		t.Errorf("%d databases still open", n)
	}
	if _, err := os.Stat(filepath.Join(h.root, "users", id)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("half-made account directory remains: %v", err)
	}
	// The id is free again, not stuck as "exists" or "deleting".
	fail.Store(false)
	if err := h.registry.Create(context.Background(), id); err != nil {
		t.Errorf("Create after the failure = %v", err)
	}
}

func TestFailedBuildIsNotCachedOnAcquire(t *testing.T) {
	var fail atomic.Bool
	build := func(id string, db *sql.DB) (http.Handler, error) {
		if fail.Load() {
			return nil, errors.New("wiring failed")
		}
		return buildApp(id, db)
	}
	root := t.TempDir()
	h := newHarness(t, root, 1, sqlite.MigrateGate, nil)
	u := h.newUser()
	if err := h.registry.Close(); err != nil { // a fresh registry has nothing cached
		t.Fatal(err)
	}
	reg, err := tenancy.NewRegistry(tenancy.Options{Root: root, MaxOpen: 1, Build: build})
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	fail.Store(true)
	lease, err := reg.Acquire(context.Background(), u.id)
	if err == nil {
		lease.Release()
		t.Fatal("Acquire succeeded with a failing builder")
	}
	if n := reg.OpenCount(); n != 0 {
		t.Errorf("a failed open occupies %d slot(s)", n)
	}
	fail.Store(false)
	lease, err = reg.Acquire(context.Background(), u.id)
	if err != nil {
		t.Fatalf("Acquire after the failure = %v", err)
	}
	lease.Release()
}

// A builder that panics must not leave its entry in the open map: the slot is
// free (OpenCount 0, and with MaxOpen 1 the next Acquire is not ErrBusy) and
// the next Acquire opens the account afresh instead of reusing the failed
// entry. The lease the panicking open gives back is not observable from here:
// the entry has already left the map, so neither Delete nor Close waits on it.
func TestPanickingBuilderRemovesItsEntrySoTheAccountOpensAgain(t *testing.T) {
	var explode atomic.Bool
	build := func(id string, db *sql.DB) (http.Handler, error) {
		if explode.Load() {
			panic("boom")
		}
		return buildApp(id, db)
	}
	root := t.TempDir()
	h := newHarness(t, root, 1, sqlite.MigrateGate, nil)
	u := h.newUser()
	if err := h.registry.Close(); err != nil { // a fresh registry has nothing cached
		t.Fatal(err)
	}
	reg, err := tenancy.NewRegistry(tenancy.Options{Root: root, MaxOpen: 1, Build: build})
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	explode.Store(true)
	func() {
		defer func() {
			if recover() == nil {
				t.Error("the panic was swallowed")
			}
		}()
		if l, err := reg.Acquire(context.Background(), u.id); err == nil {
			l.Release()
		}
	}()
	if n := reg.OpenCount(); n != 0 {
		t.Errorf("a panicked open occupies %d slot(s)", n)
	}
	explode.Store(false)
	// The failed entry must have left its slot, or this would be ErrBusy.
	lease, err := reg.Acquire(context.Background(), u.id)
	if err != nil {
		t.Fatalf("Acquire after the panic = %v", err)
	}
	if lease.Handler == nil {
		t.Error("the account reopened without a handler: the failed entry was reused")
	}
	if n := reg.OpenCount(); n != 1 {
		t.Errorf("after reopening, %d slot(s) are open, want 1", n)
	}
	lease.Release()
	// The reopened account deletes normally. This does not guard the release
	// of the panicked open's lease (see above); it guards that the entry
	// Delete finds is the fresh, released one.
	done := make(chan error, 1)
	go func() { done <- reg.Delete(u.id) }()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Delete of the reopened account = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Delete of the reopened account hangs")
	}
	if n := reg.OpenCount(); n != 0 {
		t.Errorf("a deleted account still occupies %d slot(s)", n)
	}
}

func TestWaiterOnASlowOpenHonoursItsContext(t *testing.T) {
	entered, proceed := make(chan struct{}), make(chan struct{})
	var slow atomic.Bool
	build := func(id string, db *sql.DB) (http.Handler, error) {
		if slow.Load() {
			close(entered)
			<-proceed
		}
		return buildApp(id, db)
	}
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, build)
	u := h.newUser()
	if err := h.registry.Close(); err != nil { // close the open entry so the next Acquire re-opens
		t.Fatal(err)
	}
	reg, err := tenancy.NewRegistry(tenancy.Options{Root: h.root, MaxOpen: 2, Build: build})
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	slow.Store(true)
	opened := make(chan error, 1)
	go func() {
		l, err := reg.Acquire(context.Background(), u.id)
		if err == nil {
			l.Release()
		}
		opened <- err
	}()
	<-entered
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := reg.Acquire(ctx, u.id); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("waiter = %v, want the context's error", err)
	}
	close(proceed)
	if err := <-opened; err != nil {
		t.Errorf("opener = %v", err)
	}
	// The abandoned waiter must not keep the account busy: Delete returns.
	// When this goes red (the cancelled waiter keeps its reference) the 10 s
	// select reports it, but the test then hangs in the deferred reg.Close,
	// which waits for that same reference, until go test's -timeout panics.
	deleted := make(chan error, 1)
	go func() { deleted <- reg.Delete(u.id) }()
	select {
	case err := <-deleted:
		if err != nil {
			t.Errorf("Delete = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Delete hangs: the cancelled waiter's lease was never returned")
	}
}

func TestReleasingALeaseTwiceDoesNotFreeASlotInUse(t *testing.T) {
	h := newHarness(t, t.TempDir(), 1, sqlite.MigrateGate, nil)
	a, b := h.newUser(), h.newUser()
	first, err := h.registry.Acquire(context.Background(), a.id)
	if err != nil {
		t.Fatal(err)
	}
	first.Release()
	first.Release() // harmless by contract
	second, err := h.registry.Acquire(context.Background(), a.id)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Release()
	// The only slot is in use by `second`; it must not be evicted.
	other, err := h.registry.Acquire(context.Background(), b.id)
	if !errors.Is(err, tenancy.ErrBusy) {
		t.Errorf("Acquire of another account = %v, want ErrBusy", err)
	}
	if err == nil {
		other.Release() // else the cleanup's Close waits for it forever and a red run hangs
	}
}

func TestDeletingTheSameAccountTwiceReportsNoAccount(t *testing.T) {
	h := newHarness(t, t.TempDir(), 2, sqlite.MigrateGate, nil)
	u := h.newUser()
	if err := h.registry.Delete(u.id); err != nil {
		t.Fatal(err)
	}
	if err := h.registry.Delete(u.id); !errors.Is(err, tenancy.ErrNoAccount) {
		t.Errorf("second Delete = %v, want ErrNoAccount", err)
	}
	if h.registry.OpenCount() != 0 {
		t.Error("a deleted account is still open")
	}
}
