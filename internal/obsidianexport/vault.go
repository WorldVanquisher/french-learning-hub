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
	"regexp"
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

// testHook lets a test act in the middle of a run; it does nothing otherwise.
var testHook = func(stage, file string) {}

// link publishes a new note; a test replaces it to stand in for a file system
// without hard links.
var link = (*os.Root).Link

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

// openDir opens the folder rel one level at a time and returns a handle bound to
// that very directory, so that what is then read or written through it cannot be
// redirected by a link put in its path later. No level may be a symbolic link.
// With create, missing levels are made. The caller closes the handle.
func (v *vault) openDir(rel string, create bool) (*os.Root, error) {
	cur, seen := v.root, ""
	for _, name := range strings.Split(rel, "/") {
		seen = path.Join(seen, name)
		next, err := openChild(cur, name, seen, create)
		if cur != v.root {
			cur.Close()
		}
		if err != nil {
			return nil, err
		}
		cur = next
	}
	return cur, nil
}

func openChild(parent *os.Root, name, rel string, create bool) (*os.Root, error) {
	if create {
		if err := parent.Mkdir(name, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, fmt.Errorf("cannot create %s: %w", rel, err)
		}
	}
	info, err := parent.Lstat(name)
	switch {
	case err != nil:
		return nil, unsafePath("cannot inspect %s: %w", rel, err)
	case !info.IsDir(): // a symbolic link is not a directory to Lstat
		return nil, unsafePath("%s is not a directory (a symbolic link is refused)", rel)
	}
	testHook("open", rel)
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, unsafePath("cannot open %s: %w", rel, err)
	}
	if opened, err := child.Stat("."); err != nil || !os.SameFile(info, opened) {
		child.Close()
		return nil, unsafePath("%s changed while it was opened", rel)
	}
	return child, nil
}

// stillAt reports an error unless the open folder d is still the one found at rel.
func (v *vault) stillAt(d *os.Root, rel string) error {
	now, err := v.openDir(rel, false)
	if err != nil {
		return unsafePath("%s was moved or replaced during the export: %w", rel, err)
	}
	defer now.Close()
	a, errA := d.Stat(".")
	b, errB := now.Stat(".")
	if errA != nil || errB != nil || !os.SameFile(a, b) {
		return unsafePath("%s was moved or replaced during the export", rel)
	}
	return nil
}

// ---- names that differ only in letter case ----

// listings caches, per folder, its entry names by lower-case name.
type listings map[string]map[string][]string

// caseClash looks along file's path for an entry that differs from a part of it
// only in letter case: Windows and the default macOS file system hold one of the
// two, so a synchronized vault would collide there. It returns that entry's path
// ("" if none) and whether it stands for one of the folders.
func (v *vault) caseClash(seen listings, file string) (string, bool, error) {
	parts, dir := strings.Split(file, "/"), "."
	for i, name := range parts {
		names, ok := seen[dir]
		if !ok {
			entries, err := fs.ReadDir(v.root.FS(), dir)
			if err != nil {
				return "", false, fmt.Errorf("listing %s: %w", dir, err)
			}
			names = map[string][]string{}
			for _, e := range entries {
				lower := strings.ToLower(e.Name())
				names[lower] = append(names[lower], e.Name())
			}
			seen[dir] = names
		}
		exact := false
		for _, other := range names[strings.ToLower(name)] {
			if other != name {
				return path.Join(dir, other), i < len(parts)-1, nil
			}
			exact = true
		}
		if !exact {
			break // nothing below exists yet
		}
		dir = path.Join(dir, name)
	}
	return "", false, nil
}

// holdsOriginals reports whether content is a note that was exported with
// original texts, as far as its frontmatter still says so: a note kept because it
// was edited, or lost its marker (CRLF line ends), still holds them.
func holdsOriginals(content string) bool {
	content = strings.TrimPrefix(content, "\ufeff") // some Windows editors add it
	rest, ok := strings.CutPrefix(strings.ReplaceAll(content, "\r\n", "\n"), "---\n")
	if !ok {
		return false
	}
	front, _, ok := strings.Cut(rest, "\n---\n")
	front = "\n" + front + "\n"
	return ok && strings.Contains(front, "\nsource: FLH\n") && strings.Contains(front, "\nincludes_original: true\n")
}

// kept describes a file that is left as it is.
func (v *vault) kept(file, reason string) (Skipped, error) {
	s := Skipped{Path: file, Reason: reason}
	exists, err := v.check(file, false)
	if err != nil || !exists {
		return s, err
	}
	content, err := v.root.ReadFile(file)
	if err != nil {
		return s, fmt.Errorf("cannot read %s: %w", file, err)
	}
	s.IncludesOriginal = holdsOriginals(string(content))
	return s, nil
}

type plan struct {
	writable map[string]bool   // notes that will hold this export
	old      map[string]string // existing content of the writable ones
	skipped  []Skipped
	dryRun   bool // decide, and write nothing
}

// plan checks every target before anything is written.
func (v *vault) plan(names []string) (*plan, error) {
	p := &plan{writable: map[string]bool{}, old: map[string]string{}}
	slices.Sort(names)
	seen := listings{}
	for _, name := range names {
		file := name + ".md"
		for dir := path.Dir(file); dir != "."; dir = path.Dir(dir) {
			if _, err := v.check(dir, true); err != nil {
				return nil, err
			}
		}
		clash, folder, err := v.caseClash(seen, file)
		if err != nil {
			return nil, err
		}
		if folder {
			return nil, unsafePath("%s differs only in letter case from a folder of the export (%s); rename it", clash, path.Dir(file))
		}
		if clash != "" {
			s, err := v.kept(file, clash+" differs from it only in letter case")
			if err != nil {
				return nil, err
			}
			p.skipped = append(p.skipped, s)
			continue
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
				p.skipped = append(p.skipped, Skipped{file, "a file without this command's marker is there", holdsOriginals(string(content))})
				continue
			case edited:
				p.skipped = append(p.skipped, Skipped{file, "the note was changed since it was exported", holdsOriginals(string(content))})
				continue
			}
			p.old[name] = string(content)
		}
		p.writable[name] = true
	}
	return p, nil
}

// apply writes the planned notes and reports older notes this export no longer
// produces. It deletes nothing but what the same run created. In a dry run the
// one step that writes is left out; everything else is the same code.
func (v *vault) apply(p *plan, notes map[string]string) (Result, error) {
	res := Result{Skipped: p.skipped}
	for _, name := range slices.Sorted(maps.Keys(p.writable)) {
		file, content := name+".md", notes[name]
		old, existed := p.old[name]
		if existed && old == content {
			res.Unchanged = append(res.Unchanged, file)
			continue
		}
		if !p.dryRun {
			if err := v.write(file, old, content, existed); err != nil {
				return res, fmt.Errorf("writing %s (%d notes written before it): %w", file, len(res.Written), err)
			}
		}
		res.Written = append(res.Written, file)
		if existed {
			res.Replaced = append(res.Replaced, file)
		}
	}
	var err error
	res.Stale, res.Leftover, err = v.stale(notes)
	return res, err
}

// write puts one note in place: a new one, or content over old. The folder is
// held open from its check on, and checked again before and after the note
// appears; if it was moved or replaced meanwhile, the write is taken back.
func (v *vault) write(file, old, content string, existed bool) error {
	rel, base := path.Split(file)
	rel = path.Clean(rel)
	d, err := v.openDir(rel, true)
	if err != nil {
		return err
	}
	defer d.Close()
	testHook("write", file)
	if err := v.stillAt(d, rel); err != nil {
		return err
	}
	check := func() error {
		if err := v.stillAt(d, rel); err != nil {
			return err
		}
		testHook("publish", file)
		return nil
	}
	if existed {
		err = replace(d, base, old, content, check)
	} else {
		err = create(d, base, content, check)
	}
	if err != nil {
		return err
	}
	testHook("published", file)
	moved := v.stillAt(d, rel)
	if moved == nil {
		return nil
	}
	if existed {
		err = replace(d, base, content, old, func() error { return nil })
	} else if now, readErr := d.ReadFile(base); readErr != nil || string(now) != content {
		err = errors.New("the file under that name is no longer the one this run created")
	} else {
		err = d.Remove(base) // created by this call
	}
	if err != nil {
		return errors.Join(moved, fmt.Errorf("and the write of %s could not be taken back: %w", file, err))
	}
	return moved
}

// No note is ever written under its own name: its content goes to a temporary
// file in the same folder, is flushed to disk, and then appears under the name in
// one step. A run that is killed leaves at most that temporary file.
const tempPrefix, tempSuffix = ".flh-export-", ".tmp"

var tempName = regexp.MustCompile(`^` + regexp.QuoteMeta(tempPrefix) + `[0-9a-f]{16}` + regexp.QuoteMeta(tempSuffix) + `$`)

// writeTemp writes content to a new temporary file in d and returns its name.
func writeTemp(d *os.Root, content string) (string, error) {
	var random [8]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	name := tempPrefix + hex.EncodeToString(random[:]) + tempSuffix
	f, err := d.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return "", err
	}
	_, err = f.WriteString(content[:len(content)/2])
	if err == nil {
		testHook("half", name)
		_, err = f.WriteString(content[len(content)/2:])
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = d.Remove(name) // created by this call
		return "", err
	}
	return name, nil
}

// create adds a new note and refuses to touch anything already there: the
// temporary file is linked to the name, which fails if the name is taken (a
// rename would overwrite). check runs last before that.
func create(d *os.Root, name, content string, check func() error) error {
	tmp, err := writeTemp(d, content)
	if err != nil {
		return err
	}
	defer func() { _ = d.Remove(tmp) }()
	if err := check(); err != nil {
		return err
	}
	if err := link(d, tmp, name); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("a file appeared there during the export: %w", err)
		}
		return fmt.Errorf("cannot link the new note into place (the vault's file system must support hard links): %w", err)
	}
	return nil
}

// replace swaps in new content through a temporary file, if the note still is
// what was read before. check runs last before that comparison.
func replace(d *os.Root, name, old, content string, check func() error) error {
	tmp, err := writeTemp(d, content)
	if err != nil {
		return err
	}
	defer func() { _ = d.Remove(tmp) }() // gone already after a rename
	if err := check(); err != nil {
		return err
	}
	if info, err := d.Lstat(name); err != nil || !info.Mode().IsRegular() {
		return errors.New("the note changed during the export")
	}
	if now, err := d.ReadFile(name); err != nil || string(now) != old {
		return errors.New("the note changed during the export")
	}
	return d.Rename(tmp, name)
}

// stale lists marked notes under the managed folder that are not part of notes,
// and the temporary files interrupted exports left there.
func (v *vault) stale(notes map[string]string) ([]Stale, []string, error) {
	var out []Stale
	var leftover []string
	err := fs.WalkDir(v.root.FS(), ManagedDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if p == ManagedDir && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if d.Type().IsRegular() && tempName.MatchString(d.Name()) {
			leftover = append(leftover, p)
			return nil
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
		// A note that lost its marker's place (CRLF line ends) is still listed
		// when it says it holds original texts.
		who, _ := inspect(string(content))
		if originals := holdsOriginals(string(content)); who != foreign || originals {
			out = append(out, Stale{p, originals})
		}
		return nil
	})
	if err != nil {
		return out, leftover, fmt.Errorf("listing %s: %w", ManagedDir, err)
	}
	return out, leftover, nil
}
