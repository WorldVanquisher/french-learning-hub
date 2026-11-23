#!/usr/bin/env python3
"""Self-tests for scripts/ci/case_collisions.py (standard library only).

  python3 -B -m unittest discover -s scripts/ci -p 'test_case_collisions.py'
"""
import contextlib
import importlib.util
import io
import os
import re
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
spec = importlib.util.spec_from_file_location("case_collisions", os.path.join(HERE, "case_collisions.py"))
CC = importlib.util.module_from_spec(spec)
spec.loader.exec_module(CC)

KNOWN = ["web/src/components/recordstage", "web/src/prototype/tutorsessions"]


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = CC.main(argv)
    return code, out.getvalue()


class Keys(unittest.TestCase):
    def test_extension_is_removed_and_case_folded(self):
        self.assertEqual(CC.key("web/src/components/RecordStage.tsx"), "web/src/components/recordstage")
        self.assertEqual(CC.key("web/src/components/recordStage.ts"), "web/src/components/recordstage")

    def test_only_the_final_extension_is_removed(self):
        self.assertEqual(CC.key("web/src/vite-env.d.ts"), "web/src/vite-env.d")

    def test_non_module_files_keep_their_extension(self):
        self.assertEqual(CC.key("a/REPORT.md"), "a/report.md")
        self.assertEqual(CC.key(".nvmrc"), ".nvmrc")

    def test_directories_are_case_folded_too(self):
        self.assertEqual(CC.groups(["Docs/a.md", "docs/a.md"]), {"docs/a.md": ["Docs/a.md", "docs/a.md"]})

    def test_report_md_beside_report_json_is_not_a_collision(self):
        self.assertEqual(CC.groups(["q/REPORT.md", "q/report.json"]), {})


class Groups(unittest.TestCase):
    def test_component_and_model_pair_collides(self):
        g = CC.groups(["x/RecordStage.tsx", "x/recordStage.ts", "x/other.ts"])
        self.assertEqual(g, {"x/recordstage": ["x/RecordStage.tsx", "x/recordStage.ts"]})

    def test_same_case_different_extension_does_not_collide(self):
        # workspace.css and workspace.tsx are excluded on purpose (issue note, 2026-11-22)
        self.assertEqual(CC.groups(["web/src/workspace.css", "web/src/workspace.tsx"]), {})

    def test_full_paths_that_differ_only_by_case_collide(self):
        self.assertEqual(CC.groups(["a/README.md", "a/readme.md"]), {"a/readme.md": ["a/README.md", "a/readme.md"]})

    def test_module_and_stylesheet_with_another_case_do_not_collide(self):
        self.assertEqual(CC.groups(["a/Foo.tsx", "a/foo.css"]), {})

    def test_duplicate_lines_are_one_path(self):
        self.assertEqual(CC.groups(["a/b.ts", "a/b.ts"]), {})


class Main(unittest.TestCase):
    def paths(self, lines):
        d = tempfile.mkdtemp()
        p = os.path.join(d, "paths.txt")
        with open(p, "w") as fh:
            fh.write("\n".join(lines) + "\n")
        return p

    def test_unallowed_collision_fails(self):
        code, out = run(["--paths", self.paths(["a/Foo.tsx", "a/foo.ts"])])
        self.assertEqual(code, 1)
        self.assertIn("COLLISION a/foo: a/Foo.tsx, a/foo.ts", out)

    def test_allowed_collision_passes(self):
        code, out = run(["--paths", self.paths(["a/Foo.tsx", "a/foo.ts"]), "--allow", "a/foo"])
        self.assertEqual(code, 0, out)
        self.assertIn("ALLOWED a/foo", out)

    def test_stale_allow_fails_so_the_allowlist_is_removed_after_the_rename(self):
        code, out = run(["--paths", self.paths(["a/Foo.tsx", "a/fooModel.ts"]), "--allow", "a/foo"])
        self.assertEqual(code, 1)
        self.assertIn("STALE-ALLOW a/foo", out)

    def test_root_limits_the_paths(self):
        code, _ = run(["--paths", self.paths(["a/Foo.tsx", "a/foo.ts", "b/x.ts"]), "--root", "b"])
        self.assertEqual(code, 0)

    def test_walk_skips_node_modules(self):
        d = tempfile.mkdtemp()
        for rel in ("src/ok.ts", "node_modules/pkg/A.js", "node_modules/pkg/a.ts"):
            os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True)
            open(os.path.join(d, rel), "w").close()
        code, out = run(["--repo", d])
        self.assertEqual(code, 0, out)
        self.assertIn("directory walk", out)


class Workflow(unittest.TestCase):
    def test_ci_runs_the_check_with_exactly_the_known_allowlist(self):
        with open(os.path.join(REPO, ".github", "workflows", "ci.yml")) as fh:
            ci = fh.read()
        line = next(l for l in ci.splitlines() if "case_collisions.py" in l and "--git" in l)
        self.assertEqual(sorted(re.findall(r"--allow (\S+)", line)), KNOWN)


if __name__ == "__main__":
    unittest.main()
