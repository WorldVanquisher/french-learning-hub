#!/usr/bin/env python3
"""Local rehearsal of the invite instances, without Docker (standard library).

  python3 -B scripts/invite/drill.py WORK_DIR [--part entry|lifecycle|all] [--server BIN]

WORK_DIR must be absolute, outside the repository and new or empty. The drill builds cmd/server there,
puts scripts/invite/drill_docker_shim.py on PATH under the name `docker` (DOCKER_HOST points at no
socket), and then runs the REAL flh_invite.py and flh-daily.sh: "containers" are local processes on
127.0.0.1 with their data in WORK_DIR. Synthetic data only.

entry:     two instances; scripts/invite/probe.py against both; one instance's password and cookie
           against the other; Origin rules; how FLH_AUTH_TRUSTED_PROXIES changes sign-in limiting.
lifecycle: seed, backup, lose the data, restore, upgrade, remove, recover, reset a password, make an
           export file; then a deletion request:
           purge, search every file for the deleted text, find and delete the off-machine copy.

NOT rehearsed: containers, image builds, Docker networks (so the proxy address the app really sees),
the tunnel, nginx, TLS. Every process it starts is stopped on exit. Exit 0 all checks held, 1 not, 2 usage.
"""
import argparse
import http.client
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
PORTS = "18341-18399"


class Drill:
    def __init__(self, work, server):
        self.work, self.root = work, os.path.join(work, "instances")
        self.state = os.path.join(work, "shim-state")
        self.offsite = os.path.join(work, "offsite")
        self.failed = []
        for d in ("home", "bin", "shim-state", "offsite"):
            os.makedirs(os.path.join(work, d))
        shim = os.path.join(work, "bin", "docker")
        shutil.copy(os.path.join(HERE, "drill_docker_shim.py"), shim)
        os.chmod(shim, 0o755)
        self.server = server or os.path.join(work, "server")
        if not server:
            subprocess.run(["go", "build", "-trimpath", "-o", self.server, "./cmd/server"], cwd=REPO, check=True,
                           env=dict(os.environ, GOFLAGS="-buildvcs=false"))
        self.env = {"PATH": os.path.join(work, "bin") + ":/usr/bin:/bin", "HOME": os.path.join(work, "home"),
                    "DOCKER_HOST": "unix://" + os.path.join(work, "no-daemon.sock"), "SHIM_SERVER": self.server,
                    "SHIM_STATE": self.state, "PYTHONDONTWRITEBYTECODE": "1"}
        if shutil.which("docker", path=self.env["PATH"]) != shim:
            raise SystemExit("drill: the shim is not first on PATH; refusing to run")

    def check(self, label, ok, detail=""):
        print(f"  [{'ok' if ok else 'FAIL'}] {label}" + (f" ({detail})" if detail else ""), flush=True)
        if not ok:
            self.failed.append(label)
        return ok

    def tool(self, *args, stdin="", want=0, script="flh_invite.py", root=True):
        cmd = [sys.executable, "-B", os.path.join(HERE, script)] + (["--root", self.root] if root else []) + list(args)
        p = subprocess.run(cmd, input=stdin, capture_output=True, text=True, env=self.env, timeout=180)
        shown = " ".join(a.replace(self.work, "$WORK") for a in args)
        print(f"$ {script} {shown}  -> exit {p.returncode}", flush=True)
        if p.returncode != want:
            print((p.stdout + p.stderr)[-3000:])
        self.check(f"{script} {args[0]} exits {want}", p.returncode == want)
        return p

    # ---- talking to an instance ----
    def meta(self, name):
        with open(os.path.join(self.root, name, "instance.json")) as fh:
            return json.load(fh)

    def password(self, name):
        with open(os.path.join(self.root, name, "auth", "password")) as fh:
            return fh.read().strip()

    def call(self, name, method, path, body=None, cookie=None, headers=None, port=None):
        meta = self.meta(name)
        h = {"Host": meta["host"]}
        if body is not None:
            h.update({"Content-Type": "application/json", "Origin": "https://" + meta["host"]})
        if cookie:
            h["Cookie"] = cookie
        h.update(headers or {})
        conn = http.client.HTTPConnection("127.0.0.1", port or meta["port"], timeout=15)
        try:
            conn.request(method, path, None if body is None else json.dumps(body).encode(), h)
            r = conn.getresponse()
            raw = r.read()
            try:
                doc = json.loads(raw)
            except ValueError:
                doc = None
            return r.status, doc, r.getheader("Set-Cookie", "")
        finally:
            conn.close()

    def sign_in(self, name):
        status, _, cookie = self.call(name, "POST", "/auth/login", {"password": self.password(name)})
        self.check(f"{name} signs in with its own password", status == 204, f"status {status}")
        return cookie.split(";")[0], cookie

    def add(self, name, cookie, text):
        status, doc, _ = self.call(name, "POST", "/entries", {"original_input": text, "original_context": "drill"}, cookie)
        self.check(f"{name}: write a synthetic record", status == 201, f"status {status}")
        if doc:
            self.call(name, "POST", f"/entries/{doc['id']}/analysis", {}, cookie)

    def texts(self, name):
        cookie, _ = self.sign_in(name)
        status, doc, _ = self.call(name, "GET", "/entries?limit=100", cookie=cookie)
        rows = doc if isinstance(doc, list) else (doc or {}).get("entries", [])
        return sorted(r["original_input"] for r in rows)

    def listening(self, port):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            conn.request("GET", "/healthz")
            conn.getresponse().read()
            return True
        except OSError:
            return False
        finally:
            conn.close()

    def files_holding(self, base, needle):
        found = []
        for dirpath, _, files in os.walk(base):
            for f in files:
                path = os.path.join(dirpath, f)
                if path != self.server and os.path.isfile(path):
                    with open(path, "rb") as fh:
                        if needle.encode() in fh.read():
                            found.append(os.path.relpath(path, self.work))
        return sorted(found)

    def backups(self, name):
        base = os.path.join(self.root, name, "data.backups")
        return [os.path.join(base, n) for n in sorted(os.listdir(base))] if os.path.isdir(base) else []

    def stop_all(self):
        for f in os.listdir(self.state):
            if f.endswith(".json"):
                with open(os.path.join(self.state, f)) as fh:
                    rec = json.load(fh)
                try:
                    os.killpg(rec["pid"], signal.SIGTERM)
                except ProcessLookupError:
                    pass

    # ---- parts ----
    def create(self):
        for name in ("alice", "bruno"):
            self.tool("new", name, "--port-range", PORTS)
        self.tool("check", "all")
        self.tool("up", "all")

    def entry(self):
        print("\n== entry: probe and isolation")
        for name in ("alice", "bruno"):
            m = self.meta(name)
            p = self.tool(f"http://127.0.0.1:{m['port']}", "--host", m["host"], "--delay", "0", script="probe.py", root=False)
            print(p.stdout.rstrip())
        a_cookie, set_cookie = self.sign_in("alice")
        for flag in ("Secure", "HttpOnly", "SameSite=Strict"):
            self.check(f"session cookie is {flag}", flag in set_cookie)
        status = self.call("bruno", "POST", "/auth/login", {"password": self.password("alice")})[0]
        self.check("alice's password does not open bruno", status == 401, f"status {status}")
        status = self.call("bruno", "GET", "/entries", cookie=a_cookie)[0]
        self.check("alice's cookie does not open bruno", status == 401, f"status {status}")
        status = self.call("alice", "GET", "/entries", cookie=a_cookie)[0]
        self.check("alice's cookie opens alice", status == 200, f"status {status}")
        body = {"original_input": "Origin check", "original_context": ""}
        status = self.call("alice", "POST", "/entries", body, a_cookie)[0]
        self.check("signed-in write with the public https Origin", status == 201, f"status {status}")
        other = {"Origin": "https://" + self.meta("bruno")["host"]}
        status = self.call("alice", "POST", "/entries", body, a_cookie, other)[0]
        self.check("signed-in write with another instance's Origin is refused", status == 403, f"status {status}")
        status = self.call("alice", "GET", "/entries", cookie=a_cookie, headers={"Host": self.meta("bruno")["host"]})[0]
        self.check("alice refuses bruno's Host", status == 403, f"status {status}")
        self.trusted_proxies()

    def trusted_proxies(self):
        print("\n== entry: FLH_AUTH_TRUSTED_PROXIES (the client connects from 127.0.0.1, standing in for the proxy)")

        def attempt(xff, password="not-the-password-at-all"):
            return self.call("alice", "POST", "/auth/login", {"password": password}, headers={"X-Forwarded-For": xff})[0]

        got = [attempt("203.0.113.1") for _ in range(5)] + [attempt("203.0.113.2", self.password("alice"))]
        self.check("proxy NOT trusted (172.16.0.0/12): another visitor is locked out too, even with the right password",
                   got == [401] * 5 + [429], f"statuses {got}")
        path = os.path.join(self.root, "alice", "settings.env")
        with open(path) as fh:
            text = fh.read()
        with open(path, "w") as fh:
            fh.write(text.replace("FLH_AUTH_TRUSTED_PROXIES=172.16.0.0/12", "FLH_AUTH_TRUSTED_PROXIES=127.0.0.1/32"))
        self.tool("up", "alice")
        got = [attempt("203.0.113.1") for _ in range(6)]
        self.check("proxy trusted: the sixth failure of one visitor is limited", got == [401] * 5 + [429], f"statuses {got}")
        status = attempt("203.0.113.2", self.password("alice"))
        self.check("proxy trusted: another visitor still signs in", status == 204, f"status {status}")
        status = attempt("198.51.100.7, 203.0.113.1")
        self.check("proxy trusted: a forged left-hand address does not escape the limit", status == 429, f"status {status}")

    def lifecycle(self):
        print("\n== lifecycle: backup, loss, restore")
        a1, a2, b1 = "DRILL-ALICE-premier-7c1f", "DRILL-ALICE-after-backup-9d2e", "DRILL-BRUNO-premier-4a8b"
        self.tool("up", "all")
        self.add("alice", self.sign_in("alice")[0], a1)
        self.add("bruno", self.sign_in("bruno")[0], b1)
        before = self.texts("alice")
        bruno = self.texts("bruno")
        self.tool("backup", "all")
        good = self.backups("alice")[-1]
        print("  backup files:", ", ".join(sorted(os.listdir(good))))
        self.check("both instances answer again after the backup",
                   all(self.listening(self.meta(n)["port"]) for n in ("alice", "bruno")))
        self.add("alice", self.sign_in("alice")[0], a2)
        self.tool("stop", "alice")
        for f in os.listdir(os.path.join(self.root, "alice", "data")):
            os.remove(os.path.join(self.root, "alice", "data", f))
        print("  simulated loss: removed every file in alice/data")
        self.tool("restore", "alice", self.backups("bruno")[-1], want=2)
        self.tool("restore", "alice", good)
        self.check("restored records equal the records at backup time (the later one is gone)", self.texts("alice") == before,
                   f"{len(before)} records")
        self.check("bruno unchanged", self.texts("bruno") == bruno)

        print("\n== lifecycle: upgrade, remove, recover")
        self.tool("upgrade", "all")
        self.check("data intact after upgrade", self.texts("alice") == before and self.texts("bruno") == bruno)
        port = self.meta("bruno")["port"]
        self.tool("remove", "bruno", stdin="bruno\nremove\n")
        self.check("removed instance no longer answers", not self.listening(port))
        self.check("removed instance's data is kept", bool(self.files_holding(os.path.join(self.root, "removed"), b1)))
        self.tool("recover", "bruno")
        self.tool("up", "bruno")
        self.check("data intact after recover", self.texts("bruno") == bruno)

        print("\n== lifecycle: password reset, export request (docs/INVITE.md)")
        old = self.password("alice")
        with open(os.path.join(self.root, "alice", "auth", "password"), "w") as fh:
            fh.write(secrets.token_urlsafe(24) + "\n")
        self.tool("stop", "alice")
        self.tool("up", "alice")
        status = self.call("alice", "POST", "/auth/login", {"password": old})[0]
        self.check("the old password no longer signs in after stop + up", status == 401, f"status {status}")
        self.check("the new password does, and the data is there", self.texts("alice") == before)
        self.tool("backup", "alice")
        work = os.path.join(self.work, "export")
        shutil.copytree(self.backups("alice")[-1], work)
        out = os.path.join(work, "export.db")
        subprocess.run(["sqlite3", os.path.join(work, "app.db"), f"VACUUM INTO '{out}';"], check=True)
        rows = subprocess.run(["sqlite3", "-readonly", out, "PRAGMA integrity_check; SELECT original_input FROM learning_entries;"],
                              capture_output=True, text=True, check=True).stdout.split()
        self.check("the single export file passes integrity_check and holds the record", rows[0] == "ok" and a1 in rows)
        shutil.rmtree(work)

        print("\n== lifecycle: deletion request for alice")
        off = os.path.join(self.offsite, "alice-copy")
        shutil.copytree(self.backups("alice")[-1], off)
        print("  an off-machine copy of one backup was made first (offsite/)")
        self.tool("remove", "alice", stdin="alice\nremove\n")
        self.tool("purge", "alice", stdin="alice\ndelete\n")
        for needle in (a1, "DRILL-ALICE"):
            left = self.files_holding(self.root, needle)
            self.check(f"no file under the instance root holds {needle}", not left, ", ".join(left))
        left = self.files_holding(self.work, a1)
        self.check("checklist search finds the remaining copy outside the root, and only that",
                   left == ["offsite/alice-copy/app.db"], ", ".join(left) or "nothing")
        print("  why it must be deleted: the copy can still bring the data back")
        self.tool("new", "alice", "--port-range", PORTS)
        mine = os.path.join(self.root, "alice", "data.backups")
        os.mkdir(mine, 0o700)
        shutil.copytree(off, os.path.join(mine, "alice-copy"))
        self.tool("restore", "alice", os.path.join(mine, "alice-copy"))
        self.check("restoring the off-machine copy brings the deleted records back", a1 in self.texts("alice"))
        self.tool("remove", "alice", stdin="alice\nremove\n")
        self.tool("purge", "alice", stdin="alice\ndelete\n")
        shutil.rmtree(off)
        left = self.files_holding(self.work, "DRILL-ALICE")
        self.check("after deleting the off-machine copy no file anywhere in WORK_DIR holds alice's text (logs included)",
                   not left, ", ".join(left))
        self.check("bruno unchanged at the end", self.texts("bruno") == bruno)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("work")
    ap.add_argument("--part", choices=("entry", "lifecycle", "all"), default="all")
    ap.add_argument("--server")
    a = ap.parse_args(argv)
    work = os.path.realpath(a.work)
    if not os.path.isabs(a.work) or work == REPO or work.startswith(REPO + os.sep) or (os.path.exists(work) and os.listdir(work)):
        print("refused: WORK_DIR must be absolute, outside the repository and new or empty", file=sys.stderr)
        return 2
    os.makedirs(work, exist_ok=True)
    d = Drill(work, a.server and os.path.realpath(a.server))
    try:
        print("drill: local processes and a docker SHIM; no container, tunnel, nginx or TLS is involved")
        d.create()
        if a.part in ("entry", "all"):
            d.entry()
        if a.part in ("lifecycle", "all"):
            d.lifecycle()
    finally:
        d.stop_all()
    print(f"\ndrill {a.part}: " + ("OK" if not d.failed else f"{len(d.failed)} FAILED: " + "; ".join(d.failed)))
    return 1 if d.failed else 0


if __name__ == "__main__":
    sys.exit(main())
