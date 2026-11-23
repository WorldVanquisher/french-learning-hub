// Command routeinventory writes the machine-readable route inventory of the
// HTTP API (R6-REL-021): every `mux.HandleFunc("METHOD /path", …)` registration
// in internal/transport/http (non-test files except ExcludedFiles: workbench.go,
// the static and /api prefix mux, and migration_blocked.go, the migration-gate
// blocked-mode mux), read with go/ast, plus for each
// route whether the FLH-073 public demo boundary lets it through, whether it
// writes, and whether it exists only in public demo mode.
//
//	go run ./scripts/release/routeinventory            # JSON to stdout
//	go run ./scripts/release/routeinventory -o docs/validation/R6-ROUTES.json
//	go run ./scripts/release/routeinventory -check docs/validation/R6-ROUTES.json
//
// The public-demo column is decided by calling transporthttp.NewPublicDemoBoundary
// itself with a synthetic request (path parameters replaced by 1), so it cannot
// drift from the server's allowlist. -check exits 1 when the file differs from a
// fresh inventory (the drift test in inventory_test.go runs the same check).
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"

	transporthttp "french-learning-app/internal/transport/http"
)

// Format names the JSON layout; bump it when a field changes meaning.
const Format = "flh-route-inventory/v1"

// Route is one registered method + path pattern.
type Route struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	// File is the registering source file (relative to the repository).
	File string `json:"file"`
	// Write is true for every method other than GET and HEAD.
	Write bool `json:"write"`
	// PublicDemoAllowed: the FLH-073 boundary passes this method and path
	// (path parameters replaced by 1) to the handler.
	PublicDemoAllowed bool `json:"public_demo_allowed"`
	// RegisteredWhen: "always", "public_demo_mode" (registerPublicDemoRoutes;
	// a normal server answers 404) or "auth_session_mode" (registerAuthRoutes;
	// only with FLH_AUTH_MODE=session).
	RegisteredWhen string `json:"registered_when"`
	// Public: reachable without a session when authentication is on
	// (/healthz, /readyz and the sign-in routes).
	Public bool `json:"public"`
}

// Inventory is the whole file.
type Inventory struct {
	Format    string  `json:"format"`
	Generator string  `json:"generator"`
	Counts    Counts  `json:"counts"`
	Routes    []Route `json:"routes"`
}

// Counts are derived from Routes; they are never written by hand.
type Counts struct {
	Total                    int            `json:"total"`
	ByMethod                 map[string]int `json:"by_method"`
	ByRegisteredWhen         map[string]int `json:"by_registered_when"`
	PublicGET                int            `json:"public_get"`
	PrivateGET               int            `json:"private_get"`
	PrivateGETNormalMode     int            `json:"private_get_normal_mode"`
	PublicDemoAllowed        int            `json:"public_demo_allowed"`
	Write                    int            `json:"write"`
	PrivateGETNote           string         `json:"private_get_note"`
	PrivateGETNormalModeNote string         `json:"private_get_normal_mode_note"`
}

var (
	publicPaths = map[string]bool{"/healthz": true, "/readyz": true, "/auth/login": true}
	param       = regexp.MustCompile(`\{[^}]+\}`)
	// registrars whose routes exist only in one mode; every other function's
	// routes are registered on every server.
	conditional = map[string]string{"registerPublicDemoRoutes": "public_demo_mode", "registerAuthRoutes": "auth_session_mode"}
)

func repoRoot() (string, error) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		return "", fmt.Errorf("cannot locate the source file")
	}
	return filepath.Abs(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

// ExcludedFiles are the non-test files of internal/transport/http that build a
// mux which is not the API route table; their registrations are never listed.
// Each entry says why. TestExcludedFilesExist keeps the list from going stale.
var ExcludedFiles = map[string]string{
	// The static and /api prefix mux (/, /assets/, /api) around the API.
	"workbench.go": "static/prefix mux, not an API route table",
	// R6-WB-004: the separate mux a server serves *instead of* the API when the
	// migration gate refused to open its database. It repeats /healthz and
	// /readyz and answers every other path with a method-less "/" catch-all
	// (503); none of it is a route of a normal server.
	"migration_blocked.go": "migration-gate blocked-mode mux (R6-WB-004), served instead of the API",
}

// Collect parses the transport package and returns its sorted inventory.
func Collect(root string) (Inventory, error) {
	dir := filepath.Join(root, "internal", "transport", "http")
	fset := token.NewFileSet()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return Inventory{}, err
	}
	var routes []Route
	seen := map[string]bool{}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || ExcludedFiles[name] != "" {
			continue
		}
		f, err := parser.ParseFile(fset, filepath.Join(dir, name), nil, 0)
		if err != nil {
			return Inventory{}, err
		}
		var parseErr error
		ast.Inspect(f, func(n ast.Node) bool {
			fn, ok := n.(*ast.FuncDecl)
			if !ok {
				return true
			}
			when := conditional[fn.Name.Name]
			if when == "" {
				when = "always"
			}
			ast.Inspect(fn, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok || len(call.Args) < 2 {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if !ok || (sel.Sel.Name != "HandleFunc" && sel.Sel.Name != "Handle") {
					return true
				}
				lit, ok := call.Args[0].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					parseErr = fmt.Errorf("%s: a route pattern that is not a string literal", fset.Position(call.Pos()))
					return false
				}
				pattern, err := strconv.Unquote(lit.Value)
				if err != nil {
					parseErr = err
					return false
				}
				method, path, ok := strings.Cut(pattern, " ")
				if !ok || method == "" || !strings.HasPrefix(path, "/") {
					parseErr = fmt.Errorf("%s: pattern %q has no method", fset.Position(call.Pos()), pattern)
					return false
				}
				if seen[pattern] {
					parseErr = fmt.Errorf("%s: pattern %q registered twice", fset.Position(call.Pos()), pattern)
					return false
				}
				seen[pattern] = true
				routes = append(routes, Route{
					Method: method, Path: path, File: filepath.ToSlash(filepath.Join("internal", "transport", "http", name)),
					Write: method != http.MethodGet && method != http.MethodHead, RegisteredWhen: when,
					Public: publicPaths[path], PublicDemoAllowed: demoAllows(method, path),
				})
				return true
			})
			return false
		})
		if parseErr != nil {
			return Inventory{}, parseErr
		}
	}
	sort.Slice(routes, func(i, j int) bool {
		if routes[i].Path != routes[j].Path {
			return routes[i].Path < routes[j].Path
		}
		return routes[i].Method < routes[j].Method
	})
	return Inventory{Format: Format, Generator: "go run ./scripts/release/routeinventory", Counts: count(routes), Routes: routes}, nil
}

func demoAllows(method, path string) bool {
	reached := false
	h := transporthttp.NewPublicDemoBoundary(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }), false)
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, param.ReplaceAllString(path, "1"), nil))
	return reached
}

func count(routes []Route) Counts {
	c := Counts{ByMethod: map[string]int{}, ByRegisteredWhen: map[string]int{},
		PrivateGETNote:           "GET routes that are not public, in any mode (the demo-only routes included): the set the 2026-11-22 count of 79 used",
		PrivateGETNormalModeNote: "private GET routes a normal (non-demo) server registers with authentication off",
	}
	for _, r := range routes {
		c.Total++
		c.ByMethod[r.Method]++
		if r.Write {
			c.Write++
		}
		c.ByRegisteredWhen[r.RegisteredWhen]++
		if r.PublicDemoAllowed {
			c.PublicDemoAllowed++
		}
		if r.Method == http.MethodGet {
			if r.Public {
				c.PublicGET++
			} else {
				c.PrivateGET++
				if r.RegisteredWhen == "always" {
					c.PrivateGETNormalMode++
				}
			}
		}
	}
	return c
}

// Marshal renders the inventory exactly as the committed file stores it.
func Marshal(inv Inventory) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetIndent("", " ")
	enc.SetEscapeHTML(false)
	if err := enc.Encode(inv); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func main() {
	out := flag.String("o", "", "write the inventory to this file (default stdout)")
	check := flag.String("check", "", "exit 1 unless this file equals a fresh inventory")
	flag.Parse()
	root, err := repoRoot()
	if err != nil {
		fmt.Fprintln(os.Stderr, "routeinventory:", err)
		os.Exit(2)
	}
	inv, err := Collect(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, "routeinventory:", err)
		os.Exit(2)
	}
	b, err := Marshal(inv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "routeinventory:", err)
		os.Exit(2)
	}
	switch {
	case *check != "":
		got, err := os.ReadFile(*check)
		if err != nil {
			fmt.Fprintln(os.Stderr, "routeinventory:", err)
			os.Exit(2)
		}
		if !bytes.Equal(got, b) {
			fmt.Fprintf(os.Stderr, "routeinventory: %s is stale; regenerate with: go run ./scripts/release/routeinventory -o %s\n", *check, *check)
			os.Exit(1)
		}
		fmt.Printf("%s is current: %d routes\n", *check, inv.Counts.Total)
	case *out != "":
		if err := os.WriteFile(*out, b, 0o644); err != nil {
			fmt.Fprintln(os.Stderr, "routeinventory:", err)
			os.Exit(2)
		}
		fmt.Printf("%d routes -> %s\n", inv.Counts.Total, *out)
	default:
		os.Stdout.Write(b)
	}
}
