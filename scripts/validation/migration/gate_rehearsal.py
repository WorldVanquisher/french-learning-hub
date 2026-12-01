#!/usr/bin/env python3
"""Migration-gate reproduction and rehearsal on synthetic databases only (R6-WB-001, R6-WB-006).

    python3 -I -B scripts/validation/migration/gate_rehearsal.py repro    --server BIN --work DIR
    python3 -I -B scripts/validation/migration/gate_rehearsal.py rehearse --server BIN --migrate BIN --work DIR

Both build a synthetic database at migration 021 (001..021 from this checkout's migrations/,
recorded in schema_migrations like the server does) holding three learning entries, in a new
directory under DIR. Nothing outside DIR is opened or written; the server listens on a free
127.0.0.1 port with every provider disabled, and is always stopped.

repro     starts BIN on the 021 database with no backup and no FLH_MIGRATE, and reports what
          happened: whether the server answered /readyz, which migrations the ledger gained and
          whether any backup existed. On the base tree this shows 022 applied silently.
rehearse  the full operator path with the gate (R6-WB-003): (1) start without a backup →
          refused, /readyz 503 migration_backup_required, nothing migrated; (2) backup (the
          flh-daily.sh layout: app.db* + SHA256SUMS after an integrity check); (3) BIN-migrate
          mark-backup → marker; (4) start → 022 applied, entries kept; (5) verify the upgraded
          database (integrity, ledger, rows); (6) restore the backup into place (021 again) →
          the marker no longer matches → refused again; (7) FLH_MIGRATE=apply → upgraded.
          Then (8, FLHX-OPS-006) a second synthetic database, current but with one ledger name
          this checkout does not ship (a newer version's): BIN-migrate status names it and
          counts every ledger row, the server becomes ready, and its log holds the warning
          once. Every step prints PASS/FAIL; exit 0 only when all pass.

Prints counts and migration names only, never a row value. Synthetic data only.
"""
import argparse
import hashlib
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))
MIGRATIONS = os.path.join(REPO, "migrations")
DB_FILES = ("app.db", "app.db-wal", "app.db-shm")
FUTURE = "999_flhx_future.sql"  # a ledger row only; no such file exists under migrations/
NEWER_WARNING = "unknown to this program"
ENV_KEEP = ("PATH", "HOME", "TMPDIR", "LANG")


def migrations_upto(last):
    names = sorted(n for n in os.listdir(MIGRATIONS) if n.endswith(".sql"))
    return [n for n in names if n <= last]


def build_db(path, last="021_listening_authored_scripts.sql", entries=3):
    con = sqlite3.connect(path)
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))")
    for name in migrations_upto(last):
        with open(os.path.join(MIGRATIONS, name), encoding="utf-8") as fh:
            con.executescript(fh.read())
        con.execute("INSERT INTO schema_migrations (name) VALUES (?)", (name,))
        con.commit()
    for i in range(entries):
        con.execute(
            "INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (f"synthetic question {i + 1}", "gate rehearsal", "2026-11-22T00:00:0%dZ" % i, "2026-11-22T00:00:0%dZ" % i),
        )
    con.commit()
    con.close()


def ledger(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return [r[0] for r in con.execute("SELECT name FROM schema_migrations ORDER BY name")]
    finally:
        con.close()


def count_entries(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return con.execute("SELECT COUNT(*) FROM learning_entries").fetchone()[0]
    finally:
        con.close()


def integrity(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return con.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        con.close()


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


class Server:
    def __init__(self, binary, db, log, extra=None):
        self.port = free_port()
        env = {k: os.environ[k] for k in ENV_KEEP if k in os.environ}
        env.update({
            "PORT": str(self.port), "LISTEN_HOST": "127.0.0.1", "DB_PATH": db,
            "AI_PROVIDER": "rule-based", "EXTRACTOR_PROVIDER": "disabled", "EMBEDDING_PROVIDER": "disabled",
        })
        env.update(extra or {})
        self.logf = open(log, "w")
        self.proc = subprocess.Popen([binary], env=env, stdout=self.logf, stderr=subprocess.STDOUT, cwd=os.path.dirname(db))

    def get(self, path):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=3) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    def wait(self, timeout=20):
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                return None
            try:
                return self.get("/readyz")
            except OSError:
                time.sleep(0.1)
        return None

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        self.logf.close()


def fresh_dir(work, name):
    d = os.path.join(work, name)
    if os.path.exists(d):
        sys.exit(f"refusing to reuse {d}: choose an empty --work")
    os.makedirs(d, mode=0o700)
    return d


def cmd_repro(a):
    data = fresh_dir(a.work, "repro-data")
    db = os.path.join(data, "app.db")
    build_db(db)
    before = ledger(db)
    srv = Server(a.server, db, os.path.join(a.work, "repro-server.log"))
    try:
        ready = srv.wait()
    finally:
        srv.stop()
    after = ledger(db)
    backups = [n for n in os.listdir(a.work) if "backup" in n]
    result = {
        "ledger_before_last": before[-1], "ledger_before_count": len(before),
        "readyz": ready, "ledger_after_last": after[-1], "ledger_after_count": len(after),
        "gained": [n for n in after if n not in before], "entries_after": count_entries(db),
        "backups_in_work": backups, "server_exit": srv.proc.returncode,
    }
    print(json.dumps(result, indent=1))
    return 0


def backup(active, backups_dir):
    """The flh-daily.sh backup layout (service stopped): app.db* copies, integrity, SHA256SUMS."""
    dest = os.path.join(backups_dir, "flh-%s" % time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()))
    os.makedirs(dest, mode=0o700)
    for n in DB_FILES:
        if os.path.exists(os.path.join(active, n)):
            shutil.copy2(os.path.join(active, n), os.path.join(dest, n))
    ok = integrity(os.path.join(dest, "app.db")) == "ok"
    with open(os.path.join(dest, "SHA256SUMS"), "w") as fh:
        for n in DB_FILES:
            p = os.path.join(dest, n)
            if os.path.exists(p):
                fh.write(f"{sha(p)}  {n}\n")
    return dest, ok


def cmd_rehearse(a):
    results = []

    def check(name, cond, detail=""):
        results.append(bool(cond))
        print(f"{'PASS' if cond else 'FAIL'} {name}{': ' + detail if detail else ''}")

    data = fresh_dir(a.work, "data")
    backups = fresh_dir(a.work, "data.backups")
    db = os.path.join(data, "app.db")
    build_db(db)
    base_ledger = ledger(db)
    head = sorted(n for n in os.listdir(MIGRATIONS) if n.endswith(".sql"))
    pending = [n for n in head if n not in base_ledger]
    check("fixture", base_ledger[-1].startswith("021_") and pending and count_entries(db) == 3,
          f"ledger {len(base_ledger)} ending {base_ledger[-1]}, pending {pending}, entries 3")

    def start(label, extra=None):
        srv = Server(a.server, db, os.path.join(a.work, f"{label}.log"), extra)
        try:
            ready = srv.wait()
            other = srv.get("/entries") if ready else None
        finally:
            srv.stop()
        with open(os.path.join(a.work, f"{label}.log")) as fh:
            log = fh.read()
        return ready, other, log

    # 1. no backup: refused, nothing migrated
    ready, other, log = start("1-no-backup")
    body = json.loads(ready[1]) if ready else {}
    check("1 refused without a backup", ready and ready[0] == 503 and body.get("reason") == "migration_backup_required",
          f"readyz {ready[0] if ready else None} reason {body.get('reason')}")
    check("1 other routes 503", other and other[0] == 503, f"GET /entries {other[0] if other else None}")
    check("1 ledger unchanged", ledger(db) == base_ledger)
    check("1 log names the commands", "FLH_MIGRATE=apply" in log and "mark-backup" in log)

    # 2. backup + 3. marker
    bdir, ok = backup(data, backups)
    check("2 backup verified", ok, os.path.basename(bdir))
    r = subprocess.run([a.migrate, "mark-backup", "-db", db, "-backup", bdir], capture_output=True, text=True)
    check("3 mark-backup", r.returncode == 0, (r.stdout + r.stderr).strip().splitlines()[-1] if (r.stdout + r.stderr).strip() else "")

    # 4. upgrade through the marker
    ready, other, log = start("4-upgrade")
    check("4 ready after upgrade", ready and ready[0] == 200, f"readyz {ready[0] if ready else None}")
    after = ledger(db)
    check("4 pending applied", all(n in after for n in pending), f"ledger {len(after)} ending {after[-1]}")
    check("4 log names the backup marker", "verified backup marker" in log)

    # 5. verify
    check("5 integrity", integrity(db) == "ok")
    check("5 entries kept", count_entries(db) == 3)

    # 6. restore the 021 backup into place; the stale marker must not let it through
    for n in DB_FILES:
        p = os.path.join(data, n)
        if os.path.exists(p):
            os.remove(p)
    for n in DB_FILES:
        if os.path.exists(os.path.join(bdir, n)):
            shutil.copy2(os.path.join(bdir, n), os.path.join(data, n))
    check("6 restored to 021", ledger(db) == base_ledger and count_entries(db) == 3)
    ready, other, log = start("6-after-restore-marker-valid")
    # The restored files are byte-identical to the backup, so the marker matches again: allowed.
    check("6 restored copy matches its marker → upgrade allowed", ready and ready[0] == 200,
          f"readyz {ready[0] if ready else None}")
    # Change the restored database (a later write), the marker must stop matching.
    for n in DB_FILES:
        p = os.path.join(data, n)
        if os.path.exists(p):
            os.remove(p)
    for n in DB_FILES:
        if os.path.exists(os.path.join(bdir, n)):
            shutil.copy2(os.path.join(bdir, n), os.path.join(data, n))
    con = sqlite3.connect(db)
    con.execute("INSERT INTO learning_entries (original_input, original_context, created_at, updated_at) VALUES ('synthetic later', '', '2026-11-22T01:00:00Z', '2026-11-22T01:00:00Z')")
    con.commit()
    con.close()
    ready, other, log = start("6-changed-after-backup")
    body = json.loads(ready[1]) if ready else {}
    check("6 database changed after the backup → refused", ready and ready[0] == 503 and body.get("reason") == "migration_backup_required")
    check("6 log says the marker does not match", "does not match" in log)

    # 7. explicit apply
    ready, other, log = start("7-apply", {"FLH_MIGRATE": "apply"})
    check("7 FLH_MIGRATE=apply upgrades", ready and ready[0] == 200 and all(n in ledger(db) for n in pending))
    check("7 entries kept", count_entries(db) == 4)

    # 8. a newer database (FLHX-OPS-006): reported by status and once in the server log, never refused
    newer = fresh_dir(a.work, "newer-data")
    db = os.path.join(newer, "app.db")
    build_db(db, last=head[-1])
    con = sqlite3.connect(db)
    con.execute("INSERT INTO schema_migrations (name) VALUES (?)", (FUTURE,))
    con.commit()
    con.close()
    newer_ledger = ledger(db)
    check("8 newer fixture", newer_ledger == head + [FUTURE] and count_entries(db) == 3,
          f"ledger {len(newer_ledger)} ending {newer_ledger[-1]}, entries 3")
    env = {k: os.environ[k] for k in ENV_KEEP if k in os.environ}

    def status(*flags):
        return subprocess.run([a.migrate, "status", "-db", db, *flags], capture_output=True, text=True, env=env)

    r = status("-json")
    try:
        st = json.loads(r.stdout)
    except ValueError:
        st = {}
    check("8 status names the unknown migration", r.returncode == 0 and st.get("unknown") == [FUTURE],
          f"exit {r.returncode} unknown {st.get('unknown')}")
    check("8 status counts every ledger row",
          st.get("ledger_count") == len(newer_ledger) and st.get("ledger_last") == FUTURE and st.get("pending") == [],
          f"ledger_count {st.get('ledger_count')} of {len(newer_ledger)}")
    r = status()
    check("8 text status names it", r.returncode == 0 and f"unknown to this binary: {FUTURE}\n" in r.stdout)
    ready, other, log = start("8-newer")
    check("8 server ready on the newer database", ready and ready[0] == 200 and other and other[0] == 200,
          f"readyz {ready[0] if ready else None} GET /entries {other[0] if other else None}")
    warnings = [line for line in log.splitlines() if NEWER_WARNING in line]
    check("8 log holds the warning once", len(warnings) == 1 and FUTURE in warnings[0], f"{len(warnings)} line(s)")
    check("8 ledger and entries unchanged", ledger(db) == newer_ledger and count_entries(db) == 3)

    passed = sum(results)
    print(f"Totals: {passed} PASS, {len(results) - passed} FAIL")
    return 0 if passed == len(results) else 1


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("repro")
    r.add_argument("--server", required=True)
    r.add_argument("--work", required=True)
    h = sub.add_parser("rehearse")
    h.add_argument("--server", required=True)
    h.add_argument("--migrate", required=True)
    h.add_argument("--work", required=True)
    a = p.parse_args()
    a.work = os.path.realpath(a.work)
    os.makedirs(a.work, exist_ok=True)
    return cmd_repro(a) if a.cmd == "repro" else cmd_rehearse(a)


if __name__ == "__main__":
    sys.exit(main())
