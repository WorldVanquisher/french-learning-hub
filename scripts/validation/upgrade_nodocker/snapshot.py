#!/usr/bin/env python3
"""Row counts and a content hash per table of a SQLite database, read-only.

    python3 -I -B snapshot.py DB [--json]        print: table  count  sha256-of-sorted-rows
    python3 -I -B snapshot.py compare A B        exit 0 when every table of A has the same count and hash in B;
                                                 tables only in B are listed with their counts (new tables)
"""
import hashlib
import json
import sqlite3
import sys


def snap(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    out = {}
    for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
        rows = sorted(repr(r) for r in con.execute(f'SELECT * FROM "{name}"'))
        out[name] = (len(rows), hashlib.sha256("\n".join(rows).encode()).hexdigest())
    con.close()
    return out


def main(argv):
    if len(argv) >= 4 and argv[1] == "compare":
        a, b = snap(argv[2]), snap(argv[3])
        bad = 0
        for t, (n, h) in a.items():
            if t == "schema_migrations":
                continue  # the ledger is expected to grow; compared separately
            if t not in b:
                print(f"MISSING  {t}"); bad += 1
            elif b[t] != (n, h):
                print(f"CHANGED  {t}: {n} -> {b[t][0]} rows" + ("" if n != b[t][0] else " (same count, different content)")); bad += 1
            else:
                print(f"same     {t:42s} {n} rows")
        for t, (n, _) in b.items():
            if t not in a:
                print(f"new      {t:42s} {n} rows")
        print("RESULT:", "OLD TABLES UNCHANGED" if not bad else f"{bad} DIFFERENCE(S)")
        return 1 if bad else 0
    snapshot = snap(argv[1])
    if "--json" in argv:
        print(json.dumps(snapshot, indent=1, sort_keys=True))
    else:
        for t, (n, h) in snapshot.items():
            print(f"{t:42s} {n:5d}  {h[:16]}")
    return 0


sys.exit(main(sys.argv))
