package obsidianexport

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
)

// ---- the marker ----

// markerPrefix starts the marker line, an Obsidian comment directly under the
// frontmatter. Its checksum covers the rest of the file, so a note edited by
// hand is told apart from one this command may replace.
const markerPrefix = "%% flh-obsidian-export v1"

func markerLine(front, rest string) string {
	sum := sha256.Sum256([]byte(front + rest))
	return markerPrefix + " sha256:" + hex.EncodeToString(sum[:]) + " %%\n"
}

// sign joins frontmatter and body around the marker line.
func sign(front, rest string) string { return front + markerLine(front, rest) + rest }

type ownership int

const (
	foreign   ownership = iota // no marker in its place
	edited                     // marked, but changed since it was written
	unchanged                  // exactly as some export wrote it
)

// inspect tells whose a file is, and its frontmatter.
func inspect(content string) (ownership, string) {
	if !strings.HasPrefix(content, "---\n") {
		return foreign, ""
	}
	i := strings.Index(content[3:], "\n---\n")
	if i < 0 {
		return foreign, ""
	}
	front, after := content[:3+i+5], content[3+i+5:]
	if !strings.HasPrefix(after, markerPrefix+" ") {
		return foreign, ""
	}
	line, rest, ok := strings.Cut(after, "\n")
	if !ok || line+"\n" != markerLine(front, rest) {
		return edited, front
	}
	return unchanged, front
}

// ---- the vault ----

type vault struct{ root *os.Root }

func unsafePath(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrUnsafePath}, args...)...)
}

// openVault opens the vault root and checks the managed folder, writing nothing.
func openVault(dir string) (*vault, error) {
	if dir == "" {
		return nil, unsafePath("choose the vault directory")
	}
	if slices.Contains(strings.Split(filepath.ToSlash(dir), "/"), "..") {
		return nil, unsafePath("the vault path must not contain %q", "..")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, unsafePath("%v", err)
	}
	info, err := os.Lstat(abs)
	if err != nil || !info.IsDir() {
		return nil, unsafePath("%q is not an existing directory (a symbolic link is refused)", dir)
	}
	root, err := os.OpenRoot(abs)
	if err != nil {
		return nil, unsafePath("cannot open %q: %v", dir, err)
	}
	opened, err := root.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		root.Close()
		return nil, unsafePath("%q changed while it was opened", dir)
	}
	v := &vault{root}
	if _, err := v.check(ManagedDir, true); err != nil {
		root.Close()
		return nil, err
	}
	return v, nil
}

func (v *vault) Close() error { return v.root.Close() }

// check refuses a symbolic link or a wrong file type at rel and reports whether
// something exists there.
func (v *vault) check(rel string, dir bool) (bool, error) {
	info, err := v.root.Lstat(rel)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return false, nil
	case err != nil:
		return false, unsafePath("cannot inspect %s: %v", rel, err)
	case info.Mode()&fs.ModeSymlink != 0:
		return false, unsafePath("%s is a symbolic link", rel)
	case dir && !info.IsDir():
		return false, unsafePath("%s is not a directory", rel)
	case !dir && !info.Mode().IsRegular():
		return false, unsafePath("%s is not a regular file", rel)
	}
	return true, nil
}

type plan struct {
	writable map[string]bool   // notes that will hold this export
	old      map[string]string // existing content of the writable ones
	skipped  []Skipped
}

// plan checks every target before anything is written.
func (v *vault) plan(names []string) (*plan, error) {
	p := &plan{writable: map[string]bool{}, old: map[string]string{}}
	slices.Sort(names)
	for _, name := range names {
		file := name + ".md"
		for dir := path.Dir(file); dir != "."; dir = path.Dir(dir) {
			if _, err := v.check(dir, true); err != nil {
				return nil, err
			}
		}
		exists, err := v.check(file, false)
		if err != nil {
			return nil, err
		}
		if exists {
			content, err := v.root.ReadFile(file)
			if err != nil {
				return nil, fmt.Errorf("cannot read %s: %w", file, err)
			}
			switch who, _ := inspect(string(content)); who {
			case foreign:
				p.skipped = append(p.skipped, Skipped{file, "a file without this command's marker is there"})
				continue
			case edited:
				p.skipped = append(p.skipped, Skipped{file, "the note was changed since it was exported"})
				continue
			}
			p.old[name] = string(content)
		}
		p.writable[name] = true
	}
	return p, nil
}

// apply writes the planned notes and reports older notes this export no longer
// produces. It deletes nothing but its own temporary files.
func (v *vault) apply(p *plan, notes map[string]string) (Result, error) {
	res := Result{Skipped: p.skipped}
	for _, name := range slices.Sorted(maps.Keys(p.writable)) {
		file, content := name+".md", notes[name]
		old, existed := p.old[name]
		if existed && old == content {
			res.Unchanged = append(res.Unchanged, file)
			continue
		}
		if err := v.root.MkdirAll(path.Dir(file), 0o755); err != nil {
			return res, fmt.Errorf("cannot create %s: %w", path.Dir(file), err)
		}
		var err error
		if existed {
			err = v.replace(file, old, content)
		} else {
			err = v.create(file, content)
		}
		if err != nil {
			return res, fmt.Errorf("writing %s (%d notes written before it): %w", file, len(res.Written), err)
		}
		res.Written = append(res.Written, file)
	}
	var err error
	res.Stale, err = v.stale(notes)
	return res, err
}

// create writes a new file and refuses to touch anything already there.
func (v *vault) create(file, content string) error {
	f, err := v.root.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = f.WriteString(content)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = v.root.Remove(file) // created by this call
	}
	return err
}

// replace swaps in new content through a temporary file, if the note still is
// what the plan read.
func (v *vault) replace(file, old, content string) error {
	var suffix [8]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return err
	}
	tmp := path.Join(path.Dir(file), ".flh-export-"+hex.EncodeToString(suffix[:])+".tmp")
	if err := v.create(tmp, content); err != nil {
		return err
	}
	defer func() { _ = v.root.Remove(tmp) }() // gone already after a rename
	if exists, err := v.check(file, false); err != nil || !exists {
		return errors.Join(errors.New("the note changed during the export"), err)
	}
	if now, err := v.root.ReadFile(file); err != nil || string(now) != old {
		return errors.New("the note changed during the export")
	}
	return v.root.Rename(tmp, file)
}

// stale lists marked notes under the managed folder that are not part of notes.
func (v *vault) stale(notes map[string]string) ([]Stale, error) {
	var out []Stale
	err := fs.WalkDir(v.root.FS(), ManagedDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if p == ManagedDir && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		name, isNote := strings.CutSuffix(p, ".md")
		if !isNote || !d.Type().IsRegular() {
			return nil
		}
		if _, produced := notes[name]; produced {
			return nil
		}
		content, err := v.root.ReadFile(p)
		if err != nil {
			return err
		}
		if who, front := inspect(string(content)); who != foreign {
			out = append(out, Stale{p, strings.Contains(front, "\nincludes_original: true\n")})
		}
		return nil
	})
	if err != nil {
		return out, fmt.Errorf("listing %s: %w", ManagedDir, err)
	}
	return out, nil
}
