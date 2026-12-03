"""Tests for agents_split_check.py (standard library only; temporary directories only)."""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import agents_split_check as C  # noqa: E402

OLD = """## Project Overview

Keep it simple.

Speaking v1:

- Never store audio.
- Never in the public demo.

Writing v1:

- No score.
- Never in the public demo.

## Working Rules

* Never run Git.
"""

AGENTS = """## Project Overview

Keep it simple.

| Contract | Read before changing |
| [`speaking.md`](docs/contracts/speaking.md) | `/speaking/*` |
| [`writing.md`](docs/contracts/writing.md) | `/writing/*` |

## Working Rules

* Never run Git.
"""

SPEAKING = """# Speaking

## Speaking v1

- Never store audio.
- Never in the public demo.
"""

WRITING = """# Writing

## Writing v1

- No score.
- Never in the public demo.
"""

ALLOW = """# comment
old: Speaking v1:
old: Writing v1:
new: | Contract | Read before changing |
new: | [`speaking.md`](docs/contracts/speaking.md) | `/speaking/*` |
new: | [`writing.md`](docs/contracts/writing.md) | `/writing/*` |
new: # Speaking
new: # Writing
new: ## Speaking v1
new: ## Writing v1
"""


class SplitCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name
        self.old = self.w("old/AGENTS.md", OLD)
        self.root = os.path.join(self.d, "new")
        self.w("new/AGENTS.md", AGENTS)
        self.w("new/docs/contracts/speaking.md", SPEAKING)
        self.w("new/docs/contracts/writing.md", WRITING)
        self.allow = self.w("allow.txt", ALLOW)

    def tearDown(self):
        self.tmp.cleanup()

    def w(self, rel, text):
        p = os.path.join(self.d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(text)
        return p

    def run_main(self, *extra):
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = C.main(["--old", self.old, "--root", self.root, *extra])
        return rc, buf.getvalue()

    def test_faithful_split_passes(self):
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 0, out)
        self.assertIn("OK:", out)

    def test_identity_passes_without_allowlist(self):
        self.root = os.path.dirname(self.old)
        rc, out = self.run_main()
        self.assertEqual(rc, 0, out)

    def test_split_without_allowlist_fails(self):
        rc, out = self.run_main()
        self.assertEqual(rc, 1)
        self.assertIn("MISSING", out)
        self.assertIn("EXTRA", out)

    def test_reworded_rule_fails(self):
        self.w("new/docs/contracts/speaking.md", SPEAKING.replace("Never store audio.", "Do not store audio."))
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("MISSING (expected 1, found 0): - Never store audio.", out)
        self.assertIn("EXTRA (expected 0, found 1) at docs/contracts/speaking.md:5: - Do not store audio.", out)

    def test_dropped_duplicate_fails(self):
        # The same sentence under two features: both copies must survive.
        self.w("new/docs/contracts/writing.md", WRITING.replace("- Never in the public demo.\n", ""))
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("MISSING (expected 2, found 1)", out)

    def test_copied_rule_fails(self):
        self.w("new/AGENTS.md", AGENTS + "- Never store audio.\n")
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("EXTRA (expected 1, found 2)", out)

    def test_indentation_is_significant(self):
        self.w("new/docs/contracts/writing.md", WRITING.replace("- No score.", "  - No score."))
        rc, _ = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)

    def test_trailing_whitespace_and_blank_lines_ignored(self):
        self.w("new/docs/contracts/writing.md", WRITING.replace("- No score.", "- No score.   \n\n"))
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 0, out)

    def test_new_allowlist_entry_may_not_hide_old_text(self):
        self.w("allow.txt", ALLOW + "new: - Never store audio.\n")
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("ALLOWLIST_NEW_IN_OLD: - Never store audio.", out)

    def test_old_allowlist_entry_must_exist(self):
        self.w("allow.txt", ALLOW + "old: Reading v1:\n")
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("ALLOWLIST_OLD_ABSENT: Reading v1:", out)

    def test_merged_duplicate(self):
        self.w("new/docs/contracts/writing.md", WRITING.replace("- Never in the public demo.\n", ""))
        self.w("allow.txt", ALLOW + "merged: - Never in the public demo.\n")
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 0, out)
        self.w("allow.txt", ALLOW + "merged: - No score.\n")
        rc, out = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 1)
        self.assertIn("ALLOWLIST_MERGED_NOT_DUPLICATE", out)

    def test_bad_allowlist_line_is_usage_error(self):
        self.w("allow.txt", "kept: x\n")
        rc, _ = self.run_main("--allowlist", self.allow)
        self.assertEqual(rc, 2)

    def test_json_output(self):
        out = os.path.join(self.d, "r.json")
        rc, _ = self.run_main("--allowlist", self.allow, "--json", out)
        self.assertEqual(rc, 0)
        with open(out, encoding="utf-8") as fh:
            res = json.load(fh)
        self.assertTrue(res["ok"])
        self.assertEqual(res["files"], ["AGENTS.md", "docs/contracts/speaking.md", "docs/contracts/writing.md"])
        self.assertEqual(res["old_nonempty_lines"], 10)

    def test_repository_allowlist_parses(self):
        allow = C.parse_allowlist(C.DEFAULT_ALLOWLIST)
        self.assertTrue(allow["old"])
        self.assertTrue(allow["new"])


if __name__ == "__main__":
    unittest.main()
