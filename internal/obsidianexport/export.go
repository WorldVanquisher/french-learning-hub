// Package obsidianexport writes learning records as Markdown notes into an
// Obsidian vault's FLH/ folder (FLH-159).
//
// It only sends GET requests, refuses invited instances, leaves the fields with
// the learner's original text out unless asked (this is not anonymization), writes the same bytes for the same data, and
// never replaces a file it did not write or that was changed since.
package obsidianexport

import "errors"

const (
	// Version names the note format.
	Version = "flh_obsidian_v1"
	// ManagedDir is the only folder of the vault that is ever written.
	ManagedDir = "FLH"
)

var (
	// ErrUnsafePath is returned for a vault or target that could write outside
	// the managed folder.
	ErrUnsafePath = errors.New("unsafe vault path")
	// ErrRefusedServer is returned before any request for a server that must
	// not be exported from.
	ErrRefusedServer = errors.New("refused server")
)

// Options configure one export.
type Options struct {
	// Vault is the root directory of the Obsidian vault.
	Vault string
	// IncludeOriginal adds the learner's own texts.
	IncludeOriginal bool
	// Zone is the IANA time zone of the learning week ("" means UTC).
	Zone string
	// AllowRemote permits a server that is not on loopback.
	AllowRemote bool
	// InviteRoots are directories of scripts/invite instances on this machine;
	// a server belonging to one of them is refused. Missing ones are ignored.
	InviteRoots []string
	// DryRun makes every check and read of a run and decides every note the
	// same way, but writes, creates and removes nothing. The Result then says
	// what a run would do now.
	DryRun bool
}

// Skipped is a note that was not written because the file there is not ours to
// replace.
type Skipped struct {
	Path, Reason string
	// IncludesOriginal: the file that stays is a note exported with original
	// texts.
	IncludesOriginal bool
}

// Stale is a note of an earlier export that this one did not produce. It is
// reported and left in place.
type Stale struct {
	Path             string
	IncludesOriginal bool
}

// Result lists what one export did. Paths are relative to the vault.
type Result struct {
	Written, Unchanged []string
	// Replaced are those of Written that take the place of a note of an
	// earlier export; the others are new notes.
	Replaced []string
	Skipped  []Skipped
	Stale    []Stale
	// Leftover are temporary files an interrupted export left behind. They may
	// hold part of a note, original texts included. They are not deleted.
	Leftover []string
}

// Run exports from the server at base into opts.Vault. token is the
// command-line bearer token ("" when sign-in is off). Everything is read and
// every target is checked before the first file is written. With opts.DryRun
// nothing is written; what only writing can show (permissions, hard links, free
// space) is then not checked.
func Run(base, token string, opts Options) (Result, error) {
	if opts.Zone == "" {
		opts.Zone = "UTC"
	}
	server, err := checkServer(base, opts.AllowRemote, opts.InviteRoots)
	if err != nil {
		return Result{}, err
	}
	if token != "" && server.sendsInClear() {
		return Result{}, refused("the command-line token would cross the network unencrypted over http; use https, or a tunnel that ends at 127.0.0.1")
	}
	vault, err := openVault(opts.Vault)
	if err != nil {
		return Result{}, err
	}
	defer vault.Close()
	data, err := fetch(server.client(token), server.base, opts.Zone, token != "")
	if err != nil {
		return Result{}, err
	}
	plan, err := vault.plan(data.names())
	if err != nil {
		return Result{}, err
	}
	plan.dryRun = opts.DryRun
	return vault.apply(plan, render(data, opts.IncludeOriginal, plan.writable))
}
