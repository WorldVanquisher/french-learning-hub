"""prototype_fixtures.py (R6-EXT-023): the GENERATED prototype modules are recognised as intact, and a hand
edit, a removed header or a repeated document is caught without any sealed handoff (hermetic)."""

import contextlib
import importlib.util
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
spec = importlib.util.spec_from_file_location("prototype_fixtures", ROOT / "scripts" / "prototype_fixtures.py")
pf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pf)


class HashCheck(unittest.TestCase):
    def modules(self):
        for module, _builder, _sub, header, const in pf.MODULES:
            yield module, (REPO / module).read_text(encoding="utf-8"), header, const

    def test_committed_modules_are_intact(self):
        for module, text, header, const in self.modules():
            with self.subTest(module=module):
                self.assertEqual(pf.hash_check(text, header, const), [])

    def test_a_hand_edit_is_caught(self):
        for module, text, header, const in self.modules():
            with self.subTest(module=module):
                i = text.index('"text": "') + len('"text": "')
                edited = text[:i] + "X" + text[i:]
                self.assertTrue(any("does not match its sha256" in p for p in pf.hash_check(edited, header, const)))

    def test_a_removed_header_or_repeated_document_is_caught(self):
        module, text, header, const = next(self.modules())
        self.assertIn("the GENERATED header is missing or changed", pf.hash_check(text.replace(header, "// edited", 1), header, const))
        import json
        import re
        m = re.search(r"export const " + const + r"\b[^=]*= (\[\n.*?\n\]);", text, re.S)
        docs = json.loads(m.group(1))
        doubled = text.replace(m.group(1), json.dumps(docs + docs[:1], ensure_ascii=False, indent=1), 1)
        self.assertIn("document names repeat", pf.hash_check(doubled, header, const))
        broken = text.replace(m.group(1), m.group(1)[:-3] + "\n]", 1)
        self.assertTrue(any("not valid JSON" in p for p in pf.hash_check(broken, header, const)))


class CheckWithoutHandoffs(unittest.TestCase):
    """R6-EXT-052: away from the NAS (no sealed handoffs) `check` runs the hash check, says
    "rebuild skipped" and exits 0; --require-rebuild turns the missing handoff into exit 3."""

    def run_check(self, *extra):
        with tempfile.TemporaryDirectory() as empty:
            return subprocess.run([sys.executable, "-I", "-B", str(ROOT / "scripts" / "prototype_fixtures.py"), "check",
                                   "--handoff-dir", str(Path(empty) / "absent"), *extra],
                                  capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"})

    def test_missing_handoffs_skip_the_rebuild(self):
        r = self.run_check()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(r.stdout.count(".ts: hash check ok"), len(pf.MODULES), r.stdout)
        self.assertIn("result: hash check ok", r.stdout)
        self.assertEqual(r.stdout.count("rebuild skipped"), len(pf.MODULES) + 1, r.stdout)
        self.assertNotIn("NOT RUN", r.stdout)

    def test_require_rebuild_fails_without_handoffs(self):
        r = self.run_check("--require-rebuild")
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)
        self.assertIn("required by --require-rebuild", r.stdout)
        self.assertNotIn("rebuild skipped", r.stdout)

    def test_a_hash_failure_still_fails_when_the_rebuild_is_skipped(self):
        module, _b, _s, header, const = pf.MODULES[0]
        real = (REPO / module).read_text(encoding="utf-8")
        orig_read = Path.read_text

        def fake_read(self, *a, **k):
            if self == REPO / module:
                return real.replace(header, "// edited", 1)
            return orig_read(self, *a, **k)

        with tempfile.TemporaryDirectory() as empty, contextlib.redirect_stdout(io.StringIO()) as out:
            Path.read_text = fake_read
            try:
                code = pf.check(Path(empty) / "absent")
            finally:
                Path.read_text = orig_read
        self.assertEqual(code, 1, out.getvalue())
        self.assertNotIn("result: hash check ok", out.getvalue())


if __name__ == "__main__":
    unittest.main()
