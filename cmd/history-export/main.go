// Command history-export writes a portable learning history export
// (learning_history_export_v1) from a running server into a directory you
// choose: NAME.ndjson (for the app's import preview) and NAME.txt (a
// readable copy). Audio and credentials are never exported; transcripts and
// notes only with -transcripts / -notes. It never overwrites a file.
//
// Since revision 2 of the format, two sections are added only on request:
// -entries (every learning entry, its texts omitted), -entry-texts (the
// entries' original input and context; implies -entries) and -vocabulary
// (every saved term with its Concept's identity and the portable keys of its
// example records).
//
// Since revision 3, two more on request: -saved-phrases (every word or phrase
// saved from a Reading or Listening text and not removed, with its source and
// date; the phrase and its sentence omitted unless -phrase-texts, which
// implies -saved-phrases) and -starter-days (the starter course days done).
//
//	history-export -dir DIR [-name NAME] [-transcripts] [-notes]
//	               [-entries] [-entry-texts] [-vocabulary]
//	               [-saved-phrases] [-phrase-texts] [-starter-days] [-url URL]
//
// The server URL resolves as -url, then FRENCH_HUB_URL, then
// http://localhost:8080. A server with FLH_AUTH_MODE=session needs
// FRENCH_HUB_TOKEN_FILE (a path to the token file, never the token itself).
package main

import (
	"flag"
	"fmt"
	"net/http"
	"os"
	"time"

	"french-learning-app/internal/clientauth"
	"french-learning-app/internal/historyexport"
)

func main() { os.Exit(run(os.Args[1:])) }

func run(args []string) int {
	fs := flag.NewFlagSet("history-export", flag.ContinueOnError)
	dir := fs.String("dir", "", "existing directory to write into (required)")
	name := fs.String("name", "learning-history-"+time.Now().Format("20060102"), "file name without extension")
	transcripts := fs.Bool("transcripts", false, "include Speaking transcript texts")
	notes := fs.Bool("notes", false, "include Mistake Notebook record texts and Writing draft texts")
	entries := fs.Bool("entries", false, "include every learning entry (texts omitted unless -entry-texts)")
	entryTexts := fs.Bool("entry-texts", false, "include the entries' original input and context (implies -entries)")
	vocabulary := fs.Bool("vocabulary", false, "include saved vocabulary terms (Concept identity and example record keys)")
	savedPhrases := fs.Bool("saved-phrases", false, "include saved phrases (source and date; texts omitted unless -phrase-texts)")
	phraseTexts := fs.Bool("phrase-texts", false, "include the saved phrases' phrase and sentence (implies -saved-phrases)")
	starterDays := fs.Bool("starter-days", false, "include the starter course days done")
	base := fs.String("url", "", "server URL (default FRENCH_HUB_URL, then http://localhost:8080)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *base == "" {
		*base = os.Getenv("FRENCH_HUB_URL")
	}
	if *base == "" {
		*base = "http://localhost:8080"
	}
	token, err := clientauth.TokenFromEnv(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "history-export:", err)
		return 2
	}
	client := clientauth.Client(&http.Client{Timeout: 60 * time.Second}, token)
	files, err := historyexport.Run(client, *base, *dir, *name, historyexport.Options{Transcripts: *transcripts, Notes: *notes, Entries: *entries || *entryTexts, EntryTexts: *entryTexts, Vocabulary: *vocabulary,
		SavedPhrases: *savedPhrases || *phraseTexts, PhraseTexts: *phraseTexts, StarterDays: *starterDays})
	if err != nil {
		fmt.Fprintln(os.Stderr, "history-export:", err)
		return 1
	}
	for _, f := range files {
		fmt.Printf("%s\topens as text: %v\tapp import: %s\n", f.Path, f.OpensText, f.AppImport)
	}
	return 0
}
