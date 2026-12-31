"""Move every stored timestamp in a throwaway FLH database back by N days (default 1).

Used by walk.mjs to stand in for "the next day": the server reads the real clock and cannot be told another, so
the learner's own history is made one day older instead. Every TEXT value that is an RFC 3339 timestamp
(YYYY-MM-DDTHH:MM:SS...) in any table is rewritten, keeping its fractional seconds and offset. Nothing else changes.
Refuses to run without --i-know-this-is-throwaway: it must never be pointed at a daily database.

  python3 -I -B shift_days.py <path/to/app.db> --i-know-this-is-throwaway [--days 1]
Prints the number of values rewritten.
"""
import argparse
import re
import sqlite3
import sys
from datetime import datetime, timedelta

PAT = re.compile(r"^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d)?$")


def shift(value: str, days: int):
    m = PAT.match(value)
    if not m:
        return None
    d = datetime.strptime(m.group(1) + "T" + m.group(2), "%Y-%m-%dT%H:%M:%S") - timedelta(days=days)
    return d.strftime("%Y-%m-%dT%H:%M:%S") + (m.group(3) or "") + (m.group(4) or "")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("db")
    ap.add_argument("--days", type=int, default=1)
    ap.add_argument("--i-know-this-is-throwaway", action="store_true")
    a = ap.parse_args()
    if not a.i_know_this_is_throwaway:
        print("refusing: pass --i-know-this-is-throwaway", file=sys.stderr)
        return 2
    con = sqlite3.connect(a.db, timeout=30)
    n = 0
    tables = [r[0] for r in con.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%'")]
    for t in tables:
        cols = [r[1] for r in con.execute(f'pragma table_info("{t}")') if "TEXT" in (r[2] or "").upper() or not r[2]]
        for c in cols:
            try:
                rows = con.execute(f'select rowid, "{c}" from "{t}" where typeof("{c}")=\'text\' and "{c}" like \'____-__-__T__:__:__%\'').fetchall()
            except sqlite3.OperationalError:
                break  # a WITHOUT ROWID table has no rowid to address its rows by; leave it alone
            for rid, v in rows:
                nv = shift(v, a.days)
                if nv and nv != v:
                    try:
                        con.execute(f'update "{t}" set "{c}"=? where rowid=?', (nv, rid))
                        n += 1
                    except sqlite3.DatabaseError:
                        pass  # an immutable table (a trigger refuses the update) keeps its value
    con.commit()
    print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
