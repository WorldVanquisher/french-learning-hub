"""snapshot.py compare: the checks the upgrade rehearsal's verdict rests on (standard library).

    python3 -B -m unittest discover -s scripts/validation/upgrade_nodocker -v
"""
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest

SNAP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "snapshot.py")


def make(path, rows, extra_table=False):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)")
    con.execute("CREATE TABLE schema_migrations (name TEXT)")
    con.executemany("INSERT INTO t (id, v) VALUES (?, ?)", rows)
    con.executemany("INSERT INTO schema_migrations VALUES (?)", [("001",)] + ([("002",)] if extra_table else []))
    if extra_table:
        con.execute("CREATE TABLE new_t (id INTEGER)")
    con.commit(); con.close()


def compare(a, b):
    p = subprocess.run([sys.executable, "-I", "-B", SNAP, "compare", a, b], capture_output=True, text=True)
    return p.returncode, p.stdout


class Compare(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.a, self.b = os.path.join(self.d.name, "a.db"), os.path.join(self.d.name, "b.db")

    def tearDown(self):
        self.d.cleanup()

    def test_identical_old_tables_with_a_new_empty_table_and_longer_ledger_pass(self):
        make(self.a, [(1, "x")]); make(self.b, [(1, "x")], extra_table=True)
        code, out = compare(self.a, self.b)
        self.assertEqual(code, 0, out)
        self.assertIn("new      new_t", out)

    def test_changed_content_with_the_same_row_count_fails(self):
        make(self.a, [(1, "x")]); make(self.b, [(1, "y")])
        code, out = compare(self.a, self.b)
        self.assertEqual(code, 1, out)
        self.assertIn("same count, different content", out)

    def test_a_missing_row_fails(self):
        make(self.a, [(1, "x"), (2, "z")]); make(self.b, [(1, "x")])
        self.assertEqual(compare(self.a, self.b)[0], 1)

    def test_a_missing_table_fails(self):
        make(self.a, [(1, "x")], extra_table=True); make(self.b, [(1, "x")])
        code, out = compare(self.a, self.b)
        self.assertEqual(code, 1, out)
        self.assertIn("MISSING  new_t", out)


if __name__ == "__main__":
    unittest.main()
