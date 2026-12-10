package publicdemo_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"french-learning-app/internal/publicdemo"
)

// gatedE5 is fakeE5 that holds the first POST until release is closed.
func gatedE5(t *testing.T) (fake *fakeE5, base string, arrived, release chan struct{}) {
	t.Helper()
	fake, arrived, release = newFakeE5(32), make(chan struct{}), make(chan struct{})
	var posts atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && posts.Add(1) == 1 {
			close(arrived)
			<-release
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return fake, srv.URL + "/v1", arrived, release
}

func waitArrived(t *testing.T, c <-chan struct{}) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(30 * time.Second):
		t.Fatal("no POST arrived")
	}
}

// Two preparations on one work directory must not overwrite each other's
// accounting: the second stops before it contacts the service.
func TestEmbed_SecondRunOnTheSameWorkDirectoryIsRefused(t *testing.T) {
	fake, base, arrived, release := gatedE5(t)
	work := filepath.Join(t.TempDir(), "work")
	first := make(chan error, 1)
	go func() {
		_, err := publicdemo.Embed(context.Background(), fixturePath, work, embedOpts(base))
		first <- err
	}()
	waitArrived(t, arrived)
	// The same directory, spelled with a trailing slash and through a link.
	link := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(work, link); err != nil {
		t.Fatal(err)
	}
	for _, spelled := range []string{work, work + "/", link} {
		r, err := publicdemo.Embed(context.Background(), fixturePath, spelled, embedOpts(base))
		if err == nil || !strings.Contains(err.Error(), "work.lock") || !strings.Contains(err.Error(), "delete") {
			t.Errorf("second run on %s: report %+v err %v", spelled, r, err)
		}
	}
	close(release)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	posts, readyz, positions := fake.counts()
	_, st, err := publicdemo.WorkStatus(context.Background(), fixturePath, work)
	if err != nil {
		t.Fatal(err)
	}
	a := st.Accounting
	if a.UsedPosts != posts || a.UsedPositions != positions || a.UsedProbes != readyz {
		t.Fatalf("service saw %d POSTs, %d positions, %d probes; state records %+v", posts, positions, readyz, a)
	}
	if _, err := os.Stat(work + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("the finished run left its lock: %v", err)
	}
}

const embedHelperEnv = "EMBED_LOCK_HELPER"

// TestEmbedLockHelperProcess is not a test: it is the second process of
// TestEmbed_LockHoldsAcrossProcesses.
func TestEmbedLockHelperProcess(t *testing.T) {
	args := strings.Split(os.Getenv(embedHelperEnv), "\n")
	if len(args) != 2 {
		t.Skip("helper process only")
	}
	if _, err := publicdemo.Embed(context.Background(), fixturePath, args[1], embedOpts(args[0])); err != nil {
		t.Fatal(err)
	}
}

// The same with two real processes, then a killed one: its lock stays and the
// next run refuses. Errors and failed runs release their own lock.
func TestEmbed_LockHoldsAcrossProcesses(t *testing.T) {
	fake, base, arrived, release := gatedE5(t)
	work := filepath.Join(t.TempDir(), "work")
	cmd := exec.Command(os.Args[0], "-test.run=^TestEmbedLockHelperProcess$")
	cmd.Env = append(os.Environ(), embedHelperEnv+"="+base+"\n"+work)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill() }()
	defer close(release)
	waitArrived(t, arrived)
	refused := func(when string) {
		t.Helper()
		if _, err := publicdemo.Embed(context.Background(), fixturePath, work, embedOpts(base)); err == nil || !strings.Contains(err.Error(), work+".lock") {
			t.Fatalf("%s: err=%v", when, err)
		}
	}
	refused("while the other process runs")
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	refused("after the other process was killed")
	if _, readyz, _ := fake.counts(); readyz != 1 {
		t.Fatalf("readiness probes = %d, want only the first process's", readyz)
	}
}

func TestEmbed_FailedRunReleasesItsLock(t *testing.T) {
	fake := newFakeE5(32)
	fake.notReady = true
	base := startFake(t, fake)
	work := filepath.Join(t.TempDir(), "nested", "work")
	if _, err := publicdemo.Embed(context.Background(), fixturePath, work, embedOpts(base)); err == nil {
		t.Fatal("an unready service was used")
	}
	if _, err := os.Stat(work + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("lock left after an error: %v", err)
	}
}
