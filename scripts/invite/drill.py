#!/usr/bin/env python3
"""Local rehearsal of the invite instances, without Docker (standard library).

  python3 -B scripts/invite/drill.py WORK_DIR [--part entry|lifecycle|recovery|all] [--server BIN]

WORK_DIR must be absolute, outside the repository and new or empty. The drill builds cmd/server there,
puts scripts/invite/drill_docker_shim.py on PATH under the name `docker` (DOCKER_HOST points at no
socket), and then runs the REAL flh_invite.py and flh-daily.sh: "containers" are local processes on
127.0.0.1 with their data in WORK_DIR. Synthetic data only.

entry:     two instances; scripts/invite/probe.py against both; one instance's password and cookie
           against the other; Origin rules; how FLH_AUTH_TRUSTED_PROXIES changes sign-in limiting.
lifecycle: seed, backup, lose the data, restore, upgrade, remove, recover, reset a password, make an
           export file; then a deletion request:
           purge, search every file for the deleted text, find and delete the off-machine copy.

recovery:  (INV2-003) data directory deleted, database damaged, backup damaged: restore and compare
           hashes; retention (prune of old backups and of removed instances); backup --all; the systemd
           unit generator. Every docker call of the whole drill is checked for the isolated form.
networks:  (INV2-001, in entry) every instance has its own fixed /28 and its gateway as trusted proxy.

NOT rehearsed: containers, image builds, Docker networks (so the proxy address the app really sees),
the tunnel, nginx, TLS. Every process it starts is stopped on exit. Exit 0 all checks held, 1 not, 2 usage.
"""
import argparse
import datetime
import hashlib
import http.client
import ipaddress
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flh_invite as invite  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
PORTS = "18341-18399"


class Drill:
    def __init__(self, work, server):
        self.work, self.root = work, os.path.join(work, "instances")
        self.state = os.path.join(work, "shim-state")
        self.offsite = os.path.join(work, "offsite")
        self.failed = []
        self.last_calls = []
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

    # ---- every "docker" call, as the shim recorded it (INV2-004) ----
    def shim_calls(self):
        try:
            with open(os.path.join(self.state, "calls.jsonl")) as fh:
                return [json.loads(line) for line in fh]
        except OSError:
            return []

    def audit(self, calls):
        """Problems with calls that are not the isolated form: -p flh-invite-NAME, compose.yaml + this
        instance's override, this instance's settings file, a known verb; or `inspect` of such a project."""
        bad = []
        for c in calls:
            if c[:1] == ["inspect"]:
                if not c[-1].startswith("flh-invite-"):
                    bad.append(c)
                continue
            try:
                project = c[c.index("-p") + 1]
                inst = os.path.join(self.root, project[len("flh-invite-"):])
                files = [c[i + 1] for i, a in enumerate(c) if a == "-f"]
                env = c[c.index("--env-file") + 1]
                verb = c[c.index("--env-file") + 2]
                ok = (c[0] == "compose" and project.startswith("flh-invite-") and project != "french-learning-hub"
                      and files[:2] == [os.path.join(REPO, "compose.yaml"), os.path.join(inst, "override.yaml")]
                      and env == os.path.join(inst, "settings.env")
                      and verb in ("config", "ps", "build", "up", "stop", "start", "restart", "logs")
                      and not any("flh-daily" in part for part in c))
            except (ValueError, IndexError):
                ok = False
            if not ok:
                bad.append(c)
        return bad

    @staticmethod
    def verbs(calls):
        """[(project, verb, args after the verb)] without the read-only config and ps calls."""
        out = []
        for c in calls:
            if c[:1] == ["compose"]:
                i = c.index("--env-file") + 2
                if c[i] not in ("config", "ps"):
                    out.append((c[c.index("-p") + 1], c[i], c[i + 1:]))
        return out

    def tool(self, *args, stdin="", want=0, script="flh_invite.py", root=True):
        before = len(self.shim_calls())
        cmd = [sys.executable, "-B", os.path.join(HERE, script)] + (["--root", self.root] if root else []) + list(args)
        p = subprocess.run(cmd, input=stdin, capture_output=True, text=True, env=self.env, timeout=180)
        shown = " ".join(a.replace(self.work, "$WORK") for a in args)
        print(f"$ {script} {shown}  -> exit {p.returncode}", flush=True)
        if p.returncode != want:
            print((p.stdout + p.stderr)[-3000:])
        self.check(f"{script} {args[0]} exits {want}", p.returncode == want)
        self.last_calls = self.shim_calls()[before:]
        bad = self.audit(self.last_calls)
        self.check(f"  {len(self.last_calls)} docker call(s), all in the isolated form", not bad, "; ".join(map(str, bad[:2])))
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

    def dump_hash(self, db):
        """Hash of the logical content (sqlite3 .dump), read-only."""
        out = subprocess.run(["sqlite3", "-readonly", db, ".dump"], capture_output=True, check=True).stdout
        return hashlib.sha256(out).hexdigest()

    @staticmethod
    def file_hash(path):
        with open(path, "rb") as fh:
            return hashlib.sha256(fh.read()).hexdigest()

    def stop_all(self):
        for f in os.listdir(self.state):
            if f.endswith(".json") and f != "networks.json":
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

    def form_sign_in(self, name, origin):
        """The sign-in page's own form, as a browser posts it."""
        meta = self.meta(name)
        conn = http.client.HTTPConnection("127.0.0.1", meta["port"], timeout=15)
        try:
            conn.request("POST", "/auth/login", urllib.parse.urlencode({"password": self.password(name)}).encode(),
                         {"Host": meta["host"], "Origin": origin, "Sec-Fetch-Site": "same-origin",
                          "Content-Type": "application/x-www-form-urlencoded"})
            r = conn.getresponse()
            r.read()
            return r.status, r.getheader("Location", ""), r.getheader("Set-Cookie", "")
        finally:
            conn.close()

    def browser_sign_in(self, name):
        status, location, cookie = self.form_sign_in(name, "https://" + self.meta(name)["host"])
        self.check("the sign-in form works with the instance's settings", status == 303 and location == "/", f"status {status}")
        status = self.call(name, "GET", "/entries", cookie=cookie.split(";")[0])[0]
        self.check("the form's session cookie opens the instance", status == 200, f"status {status}")
        status = self.form_sign_in(name, "null")[0]
        self.check("a form with Origin null is refused (why the proxy must not send no-referrer)", status == 403, f"status {status}")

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
        self.browser_sign_in("alice")
        self.networks()
        self.trusted_proxies()

    def networks(self):
        print("\n== entry: fixed networks (INV2-001)")
        metas = {n: self.meta(n) for n in ("alice", "bruno")}
        subs = {n: ipaddress.ip_network(m["subnet"]) for n, m in metas.items()}
        self.check("each instance has its own /28 inside 10.250.0.0/16",
                   all(x.prefixlen == 28 and x.subnet_of(ipaddress.ip_network("10.250.0.0/16")) for x in subs.values())
                   and not subs["alice"].overlaps(subs["bruno"]), ", ".join(f"{n} {m['subnet']}" for n, m in metas.items()))
        for n, m in metas.items():
            with open(os.path.join(self.root, n, "settings.env")) as fh:
                got = [l.split("=", 1)[1].strip() for l in fh if l.startswith("FLH_AUTH_TRUSTED_PROXIES=")]
            self.check(f"{n}: FLH_AUTH_TRUSTED_PROXIES is the gateway {m['gateway']}/32", got == [m["gateway"] + "/32"], str(got))
        # what the docker shim resolves from the override (emulation of `docker compose config`)
        m = metas["alice"]
        inst = os.path.join(self.root, "alice")
        p = subprocess.run(["docker", "compose", "-p", "flh-invite-alice", "-f", os.path.join(REPO, "compose.yaml"), "-f",
                            os.path.join(inst, "override.yaml"), "--env-file", os.path.join(inst, "settings.env"), "config"],
                           capture_output=True, text=True, env=self.env)
        cfg = json.loads(p.stdout)["networks"]["default"]["ipam"]["config"][0]
        self.check("the resolved Compose network is the instance's subnet and gateway",
                   cfg == {"subnet": m["subnet"], "gateway": m["gateway"]}, str(cfg))
        with open(os.path.join(self.state, "networks.json")) as fh:
            claimed = json.load(fh)
        self.check("the networks the shim created after `up` are exactly the two instances' subnets",
                   claimed == {f"flh-invite-{n}": metas[n]["subnet"] for n in metas}, str(claimed))

    def trusted_proxies(self):
        print("\n== entry: FLH_AUTH_TRUSTED_PROXIES (the client connects from 127.0.0.1, standing in for the proxy)")

        def attempt(name, xff, password="not-the-password-at-all"):
            return self.call(name, "POST", "/auth/login", {"password": password}, headers={"X-Forwarded-For": xff})[0]

        gw = self.meta("alice")["gateway"]
        got = [attempt("alice", "203.0.113.1") for _ in range(5)] + [attempt("alice", "203.0.113.2", self.password("alice"))]
        self.check(f"proxy NOT trusted (the gateway {gw}/32 is not the client here): another visitor is locked out too",
                   got == [401] * 5 + [429], f"statuses {got}")
        path = os.path.join(self.root, "alice", "settings.env")
        with open(path) as fh:
            text = fh.read()
        with open(path, "w") as fh:
            fh.write(text.replace(f"FLH_AUTH_TRUSTED_PROXIES={gw}/32", "FLH_AUTH_TRUSTED_PROXIES=172.16.0.0/12"))
        self.tool("up", "alice", want=2)
        with open(path, "w") as fh:
            fh.write(text)
        self.check("a hand-edited FLH_AUTH_TRUSTED_PROXIES is refused before any docker call", self.last_calls == [])
        # carol is created with the client's address as the proxy, as a stand-in for the real gateway
        self.tool("new", "carol", "--port-range", PORTS, "--trusted-proxies", "127.0.0.1/32")
        self.tool("up", "carol")
        got = [attempt("carol", "203.0.113.1") for _ in range(6)]
        self.check("proxy trusted: the sixth failure of one visitor is limited", got == [401] * 5 + [429], f"statuses {got}")
        status = attempt("carol", "203.0.113.2", self.password("carol"))
        self.check("proxy trusted: another visitor still signs in", status == 204, f"status {status}")
        status = attempt("carol", "198.51.100.7, 203.0.113.1")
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
        first_subnet = self.meta("alice")["subnet"]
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
        self.check("a purged instance's subnet is not handed out again", self.meta("alice")["subnet"] != first_subnet)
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

    def recovery(self):
        print("\n== recovery (INV2-003): lost data, damaged database, damaged backup")
        name = "dora"
        self.tool("new", name, "--port-range", PORTS)
        self.tool("up", name)
        records = sorted(f"DRILL-DORA-{i}-{secrets.token_hex(3)}" for i in range(3))
        cookie, _ = self.sign_in(name)
        for r in records:
            self.add(name, cookie, r)
        self.tool("backup", name)
        self.check("backup stops the service and starts it again, nothing else",
                   [v[:2] for v in self.verbs(self.last_calls)] == [("flh-invite-dora", "stop"), ("flh-invite-dora", "start")],
                   str(self.verbs(self.last_calls)))
        good = self.backups(name)[-1]
        want_dump, want_file = self.dump_hash(os.path.join(good, "app.db")), self.file_hash(os.path.join(good, "app.db"))
        sums = subprocess.run(["sha256sum", "--quiet", "-c", "SHA256SUMS"], cwd=good, capture_output=True)
        self.check("the backup's own SHA256SUMS verify", sums.returncode == 0)
        late = f"DRILL-DORA-late-{secrets.token_hex(3)}"
        self.add(name, self.sign_in(name)[0], late)
        self.check("the record written after the backup is there before the loss", late in self.texts(name))
        data = os.path.join(self.root, name, "data")
        db = os.path.join(data, "app.db")

        def restored(label):
            self.check(f"{label}: logical content hash equals the backup's", self.dump_hash(db) == want_dump)
            self.check(f"{label}: app.db bytes equal the backup's", self.file_hash(db) == want_file)
            self.check(f"{label}: the three backed-up records are back, the later one is not", self.texts(name) == records)

        print("\n-- A: the data directory is emptied by mistake")
        self.tool("stop", name)
        for f in os.listdir(data):
            os.remove(os.path.join(data, f))
        self.check("nothing left in data/", os.listdir(data) == [])
        self.tool("restore", name, good)
        verbs = self.verbs(self.last_calls)
        self.check("restore stops the service, then `up -d --force-recreate`",
                   [(v, a) for _, v, a in verbs] == [("stop", []), ("up", ["-d", "--force-recreate"])], str(verbs))
        restored("A")
        self.check("the (empty) previous data directory is kept as data.before-restore-*", bool(self.leftovers(name)))

        print("\n-- B: the database file is damaged")
        time.sleep(1.1)  # restore names its staging directories to the second
        self.tool("stop", name)
        with open(db, "r+b") as fh:
            fh.seek(0)
            fh.write(secrets.token_bytes(4096))
        for side in ("-wal", "-shm"):
            if os.path.exists(db + side):
                os.remove(db + side)
        check = subprocess.run(["sqlite3", "-readonly", db, "PRAGMA integrity_check;"], capture_output=True, text=True)
        self.check("the damaged file fails the integrity check", check.stdout.strip() != "ok", (check.stdout + check.stderr).strip()[:60])
        self.tool("restore", name, good)
        restored("B")
        self.check("the damaged files are kept in a second data.before-restore-*", len(self.leftovers(name)) == 2)

        print("\n-- C: the backup itself is damaged: refused, nothing changes")
        bad = os.path.join(self.root, name, "data.backups", "damaged-copy")
        shutil.copytree(good, bad)
        with open(os.path.join(bad, "app.db"), "r+b") as fh:
            fh.seek(100)
            fh.write(b"\xff")
        self.tool("restore", name, bad, want=1)
        self.check("a damaged backup stops nothing and starts nothing",
                   not [v for v in self.verbs(self.last_calls)], str(self.verbs(self.last_calls)))
        self.check("the service still answers and the data is unchanged", self.listening(self.meta(name)["port"]) and self.dump_hash(db) == want_dump)
        shutil.rmtree(bad)

        print("\n== recovery: backup --all and retention (INV2-002)")
        self.tool("backup", "--all")
        by_project = {}
        for project, verb, _ in self.verbs(self.last_calls):
            by_project.setdefault(project, []).append(verb)
        names = {n for n in os.listdir(self.root) if os.path.isfile(os.path.join(self.root, n, "data", "app.db"))}
        self.check("backup --all touched exactly the instances with a database, each stopped then started",
                   by_project == {f"flh-invite-{n}": ["stop", "start"] for n in names}, str(by_project))
        self.check("every instance with a database has a backup", all(self.backups(n) for n in names))

        def stamp(days):
            t = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)
            return t.strftime("%Y%m%dT%H%M%SZ")

        base = os.path.join(self.root, name, "data.backups")
        old, partial = os.path.join(base, f"flh-{stamp(20)}"), os.path.join(base, f"flh-{stamp(15)}.incomplete")
        shutil.copytree(self.backups(name)[-1], old)
        shutil.copytree(self.backups(name)[-1], partial)
        newest = self.backups(name)[-1]
        self.tool("prune")
        self.check("dry run deletes nothing", os.path.isdir(old) and os.path.isdir(partial))
        self.tool("prune", "--apply")
        self.check("prune --apply deletes the 20-day-old backup and the 15-day-old partial copy, keeps the newest",
                   not os.path.exists(old) and not os.path.exists(partial) and os.path.isdir(newest))
        self.check("prune made no docker call", self.last_calls == [])
        self.check("the live data is untouched by prune", self.dump_hash(db) == want_dump)

        ezra = "DRILL-EZRA-" + secrets.token_hex(3)
        self.tool("new", "ezra", "--port-range", PORTS)
        self.tool("up", "ezra")
        self.add("ezra", self.sign_in("ezra")[0], ezra)
        self.tool("remove", "ezra", stdin="ezra\nremove\n")
        kept = os.path.join(self.root, "removed")
        copy = [os.path.join(kept, n) for n in os.listdir(kept) if n.startswith("ezra-")][0]
        young = os.path.join(kept, f"ezra-{stamp(1)}")
        os.rename(copy, young)
        self.tool("prune", "--apply")
        self.check("a removed instance younger than the grace days is kept", bool(self.files_holding(kept, ezra)))
        os.rename(young, os.path.join(kept, f"ezra-{stamp(4)}"))
        self.tool("prune", "--apply")
        self.check("a removed instance older than the grace days is deleted by prune", not self.files_holding(self.work, ezra))
        self.check("prune of a removed instance made no docker call", self.last_calls == [])

        print("\n== recovery: systemd unit generator (generates only)")
        units = os.path.join(self.work, "units")
        self.tool("--out", units, script="systemd/render.py")
        self.check("four unit files, no docker call", sorted(os.listdir(units)) ==
                   ["flh-invite-backup.service", "flh-invite-backup.timer", "flh-invite-prune.service", "flh-invite-prune.timer"]
                   and self.last_calls == [])
        analyze = shutil.which("systemd-analyze")
        if analyze:  # read-only syntax check of the two calendar values; installs nothing
            for cal in ("weekly", "daily"):
                r = subprocess.run([analyze, "calendar", cal], capture_output=True)
                self.check(f"systemd-analyze accepts OnCalendar={cal}", r.returncode == 0)

    def leftovers(self, name):
        base = os.path.join(self.root, name)
        return sorted(n for n in os.listdir(base) if n.startswith("data.before-restore-"))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("work")
    ap.add_argument("--part", choices=("entry", "lifecycle", "recovery", "all"), default="all")
    ap.add_argument("--server")
    a = ap.parse_args(argv)
    work = os.path.realpath(a.work)
    if not os.path.isabs(a.work) or work == REPO or work.startswith(REPO + os.sep) or (os.path.exists(work) and os.listdir(work)):
        print("refused: WORK_DIR must be absolute, outside the repository and new or empty", file=sys.stderr)
        return 2
    try:
        invite.check_not_daily(a.work)
    except invite.Refused as e:
        print(f"refused: {e}", file=sys.stderr)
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
        if a.part in ("recovery", "all"):
            d.recovery()
    finally:
        d.stop_all()
    print(f"\ndrill {a.part}: " + ("OK" if not d.failed else f"{len(d.failed)} FAILED: " + "; ".join(d.failed)))
    return 1 if d.failed else 0


if __name__ == "__main__":
    sys.exit(main())
