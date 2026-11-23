#!/usr/bin/env python3
"""Anonymous GET probe of every private route on a DISPOSABLE local server (R6-REL-022; standard library).

  python3 -B scripts/release/anonymous_probe.py WORK_DIR [--server BIN] [--seed none|daily]
          [--auth off|session] [--routes docs/validation/R6-ROUTES.json] [--expect-no-2xx]

WORK_DIR must be absolute, outside the repository and new or empty. The probe:

  1. builds cmd/server into WORK_DIR (unless --server names a binary);
  2. starts it on 127.0.0.1 and a free port with a FRESH database in WORK_DIR, an
     environment holding only PATH, HOME=WORK_DIR, the listener, DB_PATH, the
     rule-based analyzer and every optional provider disabled (no key, no .env);
     with --auth session also FLH_AUTH_MODE=session and a generated password file;
  3. with --seed daily, writes a small synthetic day through the API itself (entries,
     a rule-based analysis and its feedback, an authored listening script with two
     saved mistakes and a retry mark, a typed Speaking take with its transcript, a
     reading example, a writing prompt with a draft, a mock exam session). With
     --auth session the seed signs in first; the probe itself never does;
  4. sends one anonymous GET (no cookie, no Authorization) to every route of the
     inventory that is private and registered on a normal server, path parameters
     replaced by 1, and records each status;
  5. stops the server and writes WORK_DIR/probe.json (format flh-anonymous-probe/v1).

Only this script's own server is started and stopped; it refuses a WORK_DIR inside
the repository and never reads or writes any other database.

Exit: 0 done (with --expect-no-2xx: and no private route answered 2xx), 1 a finding
under --expect-no-2xx or a failed start, 2 usage or refused.
"""
import argparse
import datetime
import json
import os
import re
import secrets
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ROUTES = os.path.join(REPO, "docs", "validation", "R6-ROUTES.json")
FORMAT = "flh-anonymous-probe/v1"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def private_routes(inv):
    """Private GET routes a normal server registers (public and mode-only routes excluded)."""
    return [r for r in inv["routes"] if r["method"] == "GET" and not r["public"] and r["registered_when"] == "always"]


def call(base, method, path, body=None, headers=None, cookie=None):
    data = None if body is None else json.dumps(body).encode()
    h = {"Accept": "application/json"}
    if data is not None:
        h["Content-Type"] = "application/json"
    if cookie:
        h["Cookie"] = cookie
    h.update(headers or {})
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, parse(resp.read()), resp.headers
    except urllib.error.HTTPError as e:
        return e.code, parse(e.read()), e.headers


def parse(raw):
    """A JSON document, or None (NDJSON exports, HTML, empty bodies)."""
    try:
        return json.loads(raw)
    except ValueError:
        return None


class Seeder:
    """A small synthetic day, through the public API only. Each step records its status."""

    def __init__(self, base, cookie=None):
        self.base, self.cookie, self.steps = base, cookie, []

    def step(self, name, method, path, body=None, ok=(200, 201), headers=None):
        status, doc, _ = call(self.base, method, path, body, headers, self.cookie)
        self.steps.append({"step": name, "method": method, "path": path, "status": status, "ok": status in ok})
        return doc if status in ok else None

    def run(self):
        e1 = self.step("entry 1", "POST", "/entries", {"original_input": "Pourquoi dit-on « je me suis levé » ?",
                                                      "original_context": "synthetic probe seed"})
        self.step("entry 2", "POST", "/entries", {"original_input": "Que veut dire « flaque » ?", "original_context": "synthetic probe seed"})
        if e1:
            a = self.step("rule-based analysis", "POST", f"/entries/{e1['id']}/analysis")
            if a and a.get("id"):
                self.step("feedback accepted", "POST", f"/analyses/{a['id']}/feedback", {"status": "accepted"})
        lesson = self.step("listening script", "POST", "/listening/scripts/ls-wb1-u05")
        if lesson:
            ex, entries = lesson.get("current_exercise_id"), {}
            for item, attempt in ((1, "Le lundi."), (2, "Parce qu'il est moins cher.")):
                doc = self.step(f"capture listening item {item}", "POST", "/captures", {
                    "schema_version": "learning_capture_v1", "capture_id": f"anonymous-probe-{item}", "source": "manual",
                    "original_input": f"Je me suis trompé à la question {item} de l'écoute.",
                    "original_context": "Listening exercise: authored script (no audio or video)",
                    "source_ref": {"type": "listening_item", "record_id": ex, "item": item, "attempt": attempt}})
                if doc:
                    entries[item] = doc.get("entry_id")
            if entries.get(2):
                self.step("retry mark", "PUT", f"/mistake-notebook/items/{entries[2]}/retry", {"marked": True})
        view = self.step("speaking prompt", "POST", "/speaking/prompts/sp-invitation-reponse")
        if view:
            take = self.step("typed take", "POST", f"/speaking/exercises/{view['exercise']['id']}/takes", {"audio_source": "none"})
            if take:
                self.step("transcript", "POST", f"/speaking/takes/{take['take_id']}/transcripts",
                          {"text": "Salut Léa, merci pour ton invitation. Oui, je viens samedi vers midi."})
        self.step("reading example", "POST", "/reading/examples/rd-notice-piscine")
        task = self.step("writing prompt", "POST", "/writing/prompts/wr-invitation-anniversaire")
        tid = (task or {}).get("id") or ((task or {}).get("task") or {}).get("id")
        if tid:
            self.step("writing draft", "POST", f"/writing/tasks/{tid}/drafts",
                      {"text": "Chère Camille, merci pour ton invitation. Je viendrai samedi avec plaisir."})
        self.step("mock exam session", "POST", "/exam/sessions", {"form_id": "ce-entrainement-express"},
                  headers={"Idempotency-Key": str(uuid.uuid4())})
        return self.steps


def sign_in(base, password):
    status, _, headers = call(base, "POST", "/auth/login", {"password": password})
    if status != 204:
        raise SystemExit(f"anonymous_probe: the seed could not sign in (status {status})")
    m = re.match(r"([^=;]+=[^;]*)", headers.get("Set-Cookie", ""))
    return m.group(1) if m else None


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("work")
    ap.add_argument("--server", help="an existing server binary (default: go build ./cmd/server into WORK)")
    ap.add_argument("--seed", choices=("none", "daily"), default="none")
    ap.add_argument("--auth", choices=("off", "session"), default="off")
    ap.add_argument("--routes", default=ROUTES)
    ap.add_argument("--expect-no-2xx", action="store_true", help="exit 1 when any private route answers 2xx")
    a = ap.parse_args(argv)
    work = os.path.realpath(a.work)
    if not os.path.isabs(a.work) or work == REPO or work.startswith(REPO + os.sep) or (os.path.exists(work) and os.listdir(work)):
        print("refused: WORK_DIR must be absolute, outside the repository and new or empty", file=sys.stderr)
        return 2
    os.makedirs(work, exist_ok=True)
    with open(a.routes) as fh:
        inv = json.load(fh)
    routes = private_routes(inv)
    server = a.server
    if not server:
        server = os.path.join(work, "server")
        subprocess.run(["go", "build", "-trimpath", "-o", server, "./cmd/server"], cwd=REPO, check=True,
                       env=dict(os.environ, GOFLAGS="-buildvcs=false"))
    port = free_port()
    env = {"PATH": "/usr/bin:/bin", "HOME": work, "LISTEN_HOST": "127.0.0.1", "PORT": str(port),
           "DB_PATH": os.path.join(work, "app.db"), "AI_PROVIDER": "rule-based", "EXTRACTOR_PROVIDER": "disabled",
           "EMBEDDING_PROVIDER": "disabled", "SEMANTIC_SEARCH": "disabled", "HTTP_ALLOWED_HOSTS": ""}
    password = None
    if a.auth == "session":
        password = secrets.token_urlsafe(24)
        pw_file = os.path.join(work, "auth-password")
        fd = os.open(pw_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(password + "\n")
        env.update(FLH_AUTH_MODE="session", FLH_AUTH_PASSWORD_FILE=pw_file)
    log = open(os.path.join(work, "server.log"), "w")
    proc = subprocess.Popen([server], env=env, cwd=work, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    base = f"http://127.0.0.1:{port}"
    result = {"format": FORMAT, "started_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
              "routes_file": os.path.relpath(a.routes, REPO) if a.routes.startswith(REPO) else a.routes,
              "routes_format": inv.get("format"), "seed": a.seed, "auth": a.auth, "database": "fresh, then seeded" if a.seed != "none" else "fresh (empty)"}
    try:
        for _ in range(200):
            if proc.poll() is not None:
                break
            try:
                if call(base, "GET", "/readyz")[0] == 200:
                    break
            except OSError:
                pass
            time.sleep(0.1)
        else:
            raise SystemExit("anonymous_probe: the server did not become ready")
        if proc.poll() is not None:
            print("anonymous_probe: the server exited; see server.log", file=sys.stderr)
            return 1
        if a.seed == "daily":
            cookie = sign_in(base, password) if a.auth == "session" else None
            result["seed_steps"] = Seeder(base, cookie).run()
        rows = []
        for r in routes:
            path = re.sub(r"\{[^}]+\}", "1", r["path"])
            status = call(base, "GET", path)[0]
            rows.append({"route": r["path"], "path": path, "status": status})
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        log.close()
    two = [x for x in rows if 200 <= x["status"] < 300]
    by = {}
    for x in rows:
        by[str(x["status"])] = by.get(str(x["status"]), 0) + 1
    result.update(probed=len(rows), anonymous_2xx=len(two), answered_401=by.get("401", 0), by_status=dict(sorted(by.items())),
                  open_routes=[x["route"] for x in two], rows=rows)
    with open(os.path.join(work, "probe.json"), "w") as fh:
        json.dump(result, fh, indent=1, sort_keys=True)
        fh.write("\n")
    seeded = ""
    if a.seed == "daily":
        bad = [s["step"] for s in result["seed_steps"] if not s["ok"]]
        seeded = f"; seed {len(result['seed_steps']) - len(bad)}/{len(result['seed_steps'])} steps ok" + (f" (failed: {', '.join(bad)})" if bad else "")
    print(f"{len(rows)} private GET routes probed anonymously (auth {a.auth}, {result['database']}{seeded}): "
          f"{len(two)} answered 2xx, {by.get('401', 0)} answered 401; by status {result['by_status']}")
    return 1 if (a.expect_no_2xx and two) else 0


if __name__ == "__main__":
    sys.exit(main())
