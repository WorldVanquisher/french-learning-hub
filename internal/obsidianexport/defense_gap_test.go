package obsidianexport

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type unspecifiedConn struct{ net.Conn }

func (unspecifiedConn) RemoteAddr() net.Addr { return &net.TCPAddr{IP: net.IPv4zero, Port: 80} }

// A connection that reports an unspecified peer ends on this machine too.
func TestDial_ARemoteNameWithAnUnspecifiedPeerIsRefused(t *testing.T) {
	f, srv := newFake(t)
	real := dial
	t.Cleanup(func() { dial = real })
	dial = func(ctx context.Context, network, _ string) (net.Conn, error) {
		conn, err := real(ctx, network, hostPort(srv))
		if err != nil {
			return nil, err
		}
		return unspecifiedConn{conn}, nil
	}
	refusedBeforeAnyRequest(t, f, "http://flh.example.test:8080", Options{AllowRemote: true}, "reaches this machine")
}

// A note swapped for a link just before the rename is kept, even when the link
// leads to the very same bytes: only the file type tells the two apart.
func TestVault_NoteSwappedForALinkJustBeforeTheRenameIsKept(t *testing.T) {
	const note = "FLH/questions/flh-question-1.md"
	dir := t.TempDir()
	_, srv := newFake(t)
	mustExport(t, srv.URL, dir, original)
	v, p, notes := prepare(t, dir)
	path := filepath.Join(dir, filepath.FromSlash(note))
	swapped := false
	hook(t, func(stage, file string) {
		if stage == "publish" && file == note && !swapped {
			swapped = true
			swapForLink(t, dir, note, "flh-question-1.md.moved")
		}
	})
	_, err := v.apply(p, notes)
	if !swapped || err == nil || !strings.Contains(err.Error(), "changed during the export") {
		t.Errorf("swapped %t, error %v", swapped, err)
	}
	if info, err := os.Lstat(path); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the link was replaced: %v %v", info, err)
	}
}
