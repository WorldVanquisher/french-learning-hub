// Package historyexport writes a learning history export into a directory the
// learner selected, and never anywhere else: a file name is a single plain
// name (no separator, no "..", no leading dot), the file must not exist yet
// (no overwrite, no following a planted link), and the resolved path must sit
// directly in the selected directory.
package historyexport

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var plainName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$`)

// ErrUnsafePath is returned for any directory or name that could write
// outside the selected directory.
var ErrUnsafePath = errors.New("unsafe export path")

// SafeFile returns dir/name+ext after checking that it cannot escape dir.
func SafeFile(dir, name, ext string) (string, error) {
	if dir == "" {
		return "", fmt.Errorf("%w: choose an export directory", ErrUnsafePath)
	}
	if !plainName.MatchString(name) || strings.Contains(name, "..") || strings.HasSuffix(name, ".") {
		return "", fmt.Errorf("%w: %q is not a plain file name (letters, digits, '.', '_' and '-'; no path, no '..')", ErrUnsafePath, name)
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("%w: %q is not an existing directory", ErrUnsafePath, dir)
	}
	clean := filepath.Clean(dir)
	full := filepath.Join(clean, name+ext)
	if filepath.Dir(full) != clean || filepath.Base(full) != name+ext {
		return "", fmt.Errorf("%w: %q would leave %q", ErrUnsafePath, name+ext, dir)
	}
	return full, nil
}

// writeData and closeFile are variables so a test can make a write fail.
var (
	writeData = func(f *os.File, data []byte) error { _, err := f.Write(data); return err }
	closeFile = (*os.File).Close
)

// WriteNew writes data to path, refusing an existing file or link. If the
// write or the close fails, the file this call created is removed again.
func WriteNew(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return fmt.Errorf("%s already exists; nothing was overwritten", filepath.Base(path))
		}
		return err
	}
	created, statErr := f.Stat() // identifies the file this call created
	if err = writeData(f, data); err != nil {
		closeFile(f)
	} else {
		err = closeFile(f)
	}
	if err == nil {
		return nil
	}
	if rmErr := removeCreated(path, created, statErr); rmErr != nil {
		return fmt.Errorf("%w; a partial %s could not be removed: %v", err, filepath.Base(path), rmErr)
	}
	return err
}

// removeCreated removes path if it still names the file described by created;
// anything else found there is left alone.
func removeCreated(path string, created os.FileInfo, statErr error) error {
	if statErr != nil {
		return statErr
	}
	now, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || !os.SameFile(created, now) {
		return err
	}
	return os.Remove(path)
}

// maxResponseBytes bounds each of the server's two answers. A variable so a
// test can lower it.
var maxResponseBytes int64 = 64 << 20

// File is one written export file and how it opens.
type File struct {
	Path      string
	OpensText bool
	AppImport string // "preview only" or "none"
}

// Options are the export's optional texts and sections. EntryTexts is sent
// only with Entries, PhraseTexts only with SavedPhrases (the server refuses
// either alone).
type Options struct {
	Transcripts, Notes, Entries, EntryTexts, Vocabulary bool
	SavedPhrases, PhraseTexts, StarterDays              bool // revision 3
}

func query(opts Options, format string) string {
	q := url.Values{}
	if opts.Transcripts {
		q.Set("transcripts", "true")
	}
	if opts.Notes {
		q.Set("notes", "true")
	}
	if opts.Entries {
		q.Set("entries", "true")
		if opts.EntryTexts {
			q.Set("entry_texts", "true")
		}
	}
	if opts.Vocabulary {
		q.Set("vocabulary", "true")
	}
	if opts.SavedPhrases {
		q.Set("saved_phrases", "true")
		if opts.PhraseTexts {
			q.Set("phrase_texts", "true")
		}
	}
	if opts.StarterDays {
		q.Set("starter_days", "true")
	}
	if format != "" {
		q.Set("format", format)
	}
	return q.Encode()
}

// Run fetches the export (NDJSON and its readable text copy) from base and
// writes both into dir under name. Paths are checked before any request, and
// the NDJSON is verified (see verifyExport) before any file is written.
func Run(client *http.Client, base, dir, name string, opts Options) ([]File, error) {
	nd, err := SafeFile(dir, name, ".ndjson")
	if err != nil {
		return nil, err
	}
	txt, err := SafeFile(dir, name, ".txt")
	if err != nil {
		return nil, err
	}
	for _, p := range []string{nd, txt} {
		if _, err := os.Lstat(p); err == nil {
			return nil, fmt.Errorf("%s already exists; nothing was written", filepath.Base(p))
		}
	}
	get := func(format string) ([]byte, error) {
		resp, err := client.Get(strings.TrimRight(base, "/") + "/learning-history/export?" + query(opts, format))
		if err != nil {
			return nil, fmt.Errorf("the server did not answer: %w", err)
		}
		defer resp.Body.Close()
		// One byte past the limit tells a longer answer from one that fits.
		body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
		if err != nil {
			return nil, err
		}
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("the server answered %d", resp.StatusCode)
		}
		if int64(len(body)) > maxResponseBytes {
			return nil, fmt.Errorf("the server's answer is longer than the %d-byte limit, so nothing was written", maxResponseBytes)
		}
		return body, nil
	}
	ndjson, err := get("")
	if err != nil {
		return nil, err
	}
	text, err := get("text")
	if err != nil {
		return nil, err
	}
	// A cut-off answer, or one that is not an export, is never saved.
	if err := verifyExport(ndjson); err != nil {
		return nil, fmt.Errorf("the server's answer is not a complete export, so nothing was written: %w", err)
	}
	if err := WriteNew(nd, ndjson); err != nil {
		return nil, err
	}
	if err := WriteNew(txt, text); err != nil {
		// R6-WB-046: never leave half an export. The .ndjson was created by
		// this run a moment ago (O_EXCL), so removing it removes nothing else.
		if rmErr := os.Remove(nd); rmErr != nil {
			return nil, fmt.Errorf("%w; %s could not be removed: %v", err, filepath.Base(nd), rmErr)
		}
		return nil, err
	}
	return []File{{Path: nd, OpensText: true, AppImport: "preview only"}, {Path: txt, OpensText: true, AppImport: "none"}}, nil
}
