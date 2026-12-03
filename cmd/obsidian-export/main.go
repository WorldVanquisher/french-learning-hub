// Command obsidian-export writes learning records as Markdown notes into an
// Obsidian vault. It writes only the vault's folder FLH/: Mistake Notebook
// records, saved vocabulary, this week's practice, and questions with their
// effective explanations and Concepts. It only reads the server (GET).
//
//	obsidian-export -vault DIR [-dry-run] [-url URL] [-include-original]
//	                [-zone NAME] [-allow-remote-server] [-invite-root DIR]
//
// With -dry-run the same checks and GET requests are made and the same report is
// printed, and nothing in the vault is written, created or removed. What only
// writing can show (permissions, hard links, free space) is not checked.
//
// The fields holding the learner's original text are left out unless
// -include-original; corrected sentences and explanations are exported and can
// quote it, so this is not anonymization. Audio and credentials are never
// written. An invited instance is refused. A file that
// the command did not write, or that was edited since, is kept and reported;
// nothing is deleted.
//
// Exit status: 0 the run or the dry run finished (also when files are kept,
// stale or left over), 1 refused or failed, 2 wrong usage or an unusable token
// file.
//
// The server URL resolves as -url, then FRENCH_HUB_URL, then
// http://localhost:8080. A server with FLH_AUTH_MODE=session needs
// FRENCH_HUB_TOKEN_FILE (a path to the token file, never the token itself).
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"

	"french-learning-app/internal/clientauth"
	"french-learning-app/internal/obsidianexport"
)

// notice is printed before anything else, on every run.
const notice = `obsidian-export writes FLH content into an Obsidian vault. If the vault is
synchronized (for example by Syncthing to a NAS), whatever is exported leaves
this machine with it, and copies or old versions may remain there after you
delete a note here.
`

// A dry run says so before the report and after it: the report's lines are
// those of a real run, "written" included.
const (
	dryBefore = "dry run: nothing is written, created or removed in the vault. The report below is the one a run without -dry-run would print now.\n"
	dryAfter  = "dry run: nothing was written. A run reads the server again, and can still fail where only writing shows it (permissions, no hard links, a full disk).\n"
	dryFailed = "dry run: it stopped with an error before the plan was complete; nothing was written.\n"
)

const exitStatus = `Exit status:
  0  the run, or the dry run, finished (also when files are kept, stale or leftover)
  1  refused (server or vault path) or failed
  2  wrong or missing arguments (also after -h), or an unusable token file setting
`

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

func run(args []string, out, errOut io.Writer) int {
	fmt.Fprint(out, notice)
	fs := flag.NewFlagSet("obsidian-export", flag.ContinueOnError)
	fs.SetOutput(errOut)
	fs.Usage = func() {
		fmt.Fprintln(errOut, "Usage of obsidian-export:")
		fs.PrintDefaults()
		fmt.Fprint(errOut, exitStatus)
	}
	dry := fs.Bool("dry-run", false, "make every check and request of a run and print its report; writes nothing: no folder, note or temporary file")
	vault := fs.String("vault", "", "root directory of the Obsidian vault (required); only its FLH/ folder is written")
	base := fs.String("url", "", "server URL (default FRENCH_HUB_URL, then http://localhost:8080)")
	include := fs.Bool("include-original", false, "include the learner's own texts (questions, contexts, quoted words, titles, prompts); without it, corrected sentences and explanations can still quote them")
	zone := fs.String("zone", "UTC", "IANA time zone of the learning week, such as Europe/Paris")
	remote := fs.Bool("allow-remote-server", false, "permit a server that is not on a loopback address (your own instance only; with a token it must be https)")
	inviteRoot := fs.String("invite-root", "", "another directory of invited instances to refuse (besides FLH_INVITE_ROOT and ~/flh-invite)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *vault == "" || fs.NArg() != 0 {
		fmt.Fprintln(errOut, "obsidian-export: -vault DIR is required and no other argument is accepted")
		return 2
	}
	if *base == "" {
		*base = os.Getenv("FRENCH_HUB_URL")
	}
	if *base == "" {
		*base = "http://localhost:8080"
	}
	fail := func(code int, err error) int {
		fmt.Fprintln(errOut, "obsidian-export:", err)
		return code
	}
	roots := []string{os.Getenv("FLH_INVITE_ROOT")}
	home, err := os.UserHomeDir()
	if err != nil {
		return fail(1, errors.New("no home directory, so invited instances under it cannot be ruled out"))
	}
	roots = append(roots, filepath.Join(home, "flh-invite"))
	if *inviteRoot != "" {
		if info, err := os.Stat(*inviteRoot); err != nil || !info.IsDir() {
			return fail(1, fmt.Errorf("-invite-root %s is not a directory of invited instances", *inviteRoot))
		}
		roots = append(roots, *inviteRoot)
	}
	token, err := clientauth.TokenFromEnv(os.Getenv)
	if err != nil {
		return fail(2, err)
	}
	if *dry {
		fmt.Fprint(out, dryBefore)
	}
	res, err := obsidianexport.Run(*base, token, obsidianexport.Options{
		Vault: *vault, IncludeOriginal: *include, Zone: *zone, AllowRemote: *remote, InviteRoots: roots, DryRun: *dry,
	})
	report(out, res)
	if err != nil {
		fmt.Fprintln(out, "the run stopped early: stale and leftover files were not looked for, whatever the counts above say")
		if *dry {
			fmt.Fprint(out, dryFailed)
		}
		return fail(1, err)
	}
	included, leftOut := "were included", "were left out"
	if *dry {
		fmt.Fprint(out, dryAfter)
		included, leftOut = "would be included", "would be left out"
	}
	if *include {
		fmt.Fprintf(out, "the learner's original texts %s\n", included)
	} else {
		fmt.Fprintf(out, "the fields with the learner's original texts %s (-include-original adds them); corrected sentences and explanations can still quote them\n", leftOut)
	}
	return 0
}

// withOriginals marks a note left in the vault that holds the learner's texts.
const withOriginals = "; it was exported with original texts"

func report(out io.Writer, res obsidianexport.Result) {
	for _, p := range res.Written {
		note := "new note"
		if slices.Contains(res.Replaced, p) {
			note = "replaces the note of an earlier export"
		}
		fmt.Fprintf(out, "written\t%s\t%s\n", p, note)
	}
	for _, s := range res.Skipped {
		note := s.Reason
		if s.IncludesOriginal {
			note += withOriginals
		}
		fmt.Fprintf(out, "kept\t%s\t%s\n", s.Path, note)
	}
	for _, s := range res.Stale {
		note := "from an earlier export; not deleted"
		if s.IncludesOriginal {
			note += withOriginals
		}
		fmt.Fprintf(out, "stale\t%s\t%s\n", s.Path, note)
	}
	for _, p := range res.Leftover {
		fmt.Fprintf(out, "leftover\t%s\ta partial file of an interrupted export; it may hold original texts; not deleted, delete it by hand\n", p)
	}
	fmt.Fprintf(out, "%d written, %d unchanged, %d kept, %d stale, %d leftover\n", len(res.Written), len(res.Unchanged), len(res.Skipped), len(res.Stale), len(res.Leftover))
}
