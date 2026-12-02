package tenancy_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The experiment stays unwired: nothing but its own tests imports it, so no
// command, setting or invite instance override can turn it on, and the
// single-learner server is built without it. Wiring it is an assigned plan item
// (docs/contracts/sign-in.md); that change removes this test on purpose.
func TestNothingImportsTheExperiment(t *testing.T) {
	const self = "french-learning-app/internal/tenancy"
	root := filepath.Join("..", "..")
	commands := 0
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			name := d.Name()
			if path != root && (strings.HasPrefix(name, ".") || name == "node_modules" || path == filepath.Join(root, "internal", "tenancy")) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		if strings.HasPrefix(path, filepath.Join(root, "cmd")+string(filepath.Separator)) {
			commands++
		}
		for _, spec := range file.Imports {
			if got, _ := strconv.Unquote(spec.Path.Value); got == self {
				t.Errorf("%s imports %s", path, self)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if commands == 0 {
		t.Fatal("no Go file under cmd/ was read")
	}
}
