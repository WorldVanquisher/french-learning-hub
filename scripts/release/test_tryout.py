#!/usr/bin/env python3
"""tryout.py and tryout_seed.py: the throwaway local instance (standard library only).

  python3 -B -m unittest discover -s scripts/release -p 'test_tryout.py'

The command runs black box in a copy of the repository files it needs, with a fake `go` and a fake
`node` first on PATH: the "server" and the "workbench" they start are small loopback HTTP processes
written below. Nothing here needs Go, Node, a network or web/node_modules.
"""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
COPIED = ("scripts/release/tryout.py", "scripts/release/tryout_seed.py", "scripts/demo/review_today/seed.py")


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# A stand-in for the FLH API: empty lists until written to, and the few response fields the two
# seeds read. It records every request. It runs inside the fake server and inside these tests.
FAKE_API = r'''
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LISTS = {"/entries": "entries", "/concepts": "concepts", "/listening/materials": "materials",
         "/reading/lessons": "lessons", "/writing/tasks": "tasks", "/exam/sessions": "sessions"}


def new_state():
    return {"log": [], "data": {k: [] for k in LISTS}, "items": [], "history": {"notebook_items": 0, "speaking_exercises": 0, "speaking_takes": 0},
            "allowed_hosts": None, "next": 0}


def handler(state, record=None):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, status, body):
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def go(self):
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"null")
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            entry = {"method": self.command, "path": self.path, "host": host, "body": body}
            state["log"].append(entry)
            if record:
                record(entry)
            allowed = state["allowed_hosts"]
            if allowed is not None and host not in allowed:
                return self.reply(403, {"error": "request host is not allowed"})
            p = self.path.split("?")[0]
            if p in ("/healthz", "/readyz"):
                return self.reply(200, {"status": "ok"})
            if self.command == "GET":
                if p == "/review-today":
                    return self.reply(200, {"items": state["items"], "history": state["history"]})
                if p in LISTS:
                    return self.reply(200, {LISTS[p]: state["data"][p]})
                if p == "/prior-questions":
                    return self.reply(200, {"total_matches": 1, "results": [{}]})
                return self.reply(404, {"error": "not found"})
            state["next"] += 1
            n = state["next"]
            if p.startswith("/listening/scripts/"):
                return self.reply(201, {"current_exercise_id": n, "material": {"id": n}, "transcript": {"segments": [{"text": "Bonjour."}]}})
            if p == "/captures":
                state["data"]["/entries"].append({"id": n})
                return self.reply(201, {"entry_id": n})
            if p.startswith("/speaking/prompts/"):
                return self.reply(201, {"exercise": {"id": n}})
            if p.endswith("/takes"):
                return self.reply(201, {"take_id": n})
            if p.startswith("/mistake-notebook/"):
                return self.reply(200, {})
            return self.reply(201, {"id": n})

        do_GET = do_POST = do_PUT = go
    return H
'''

FAKE_SERVER = '''#!{python}
import json, os, signal, sys, time
{api}
here = os.path.dirname(os.path.abspath(__file__))
keep = {{k: v for k, v in os.environ.items()}}
mode = open(os.environ["FLH_TEST_MODE"]).read().split() if "FLH_TEST_MODE" in os.environ else []
open(os.path.join({probe!r}, "server.pid"), "w").write(str(os.getpid()))
with open(os.path.join({probe!r}, "server.env"), "w") as fh:
    json.dump({{"env": keep, "cwd": os.getcwd()}}, fh)
state = new_state()
state["allowed_hosts"] = set(["127.0.0.1", "localhost"] + os.environ.get("HTTP_ALLOWED_HOSTS", "").split(","))
os.makedirs(os.path.dirname(os.environ["DB_PATH"]), exist_ok=True)
open(os.environ["DB_PATH"], "w").write("fake database")


def record(entry):
    with open(os.path.join({probe!r}, "requests.jsonl"), "a") as fh:
        fh.write(json.dumps(entry) + "\\n")


srv = ThreadingHTTPServer((os.environ["LISTEN_HOST"], int(os.environ["PORT"])), handler(state, record))
signal.signal(signal.SIGTERM, lambda *a: os._exit(0))
srv.serve_forever()
'''

FAKE_GO = '''#!{python}
import os, sys
out = sys.argv[sys.argv.index("-o") + 1]
with open(os.path.join({probe!r}, "go.args"), "w") as fh:
    fh.write(" ".join(sys.argv[1:]) + "\\n" + os.environ.get("GOPROXY", "") + "\\n" + os.environ.get("GOTOOLCHAIN", ""))
with open(out, "w") as fh:
    fh.write({server!r})
os.chmod(out, 0o755)
'''

# The "workbench": serves / and forwards /api/* to FRENCH_HUB_URL, as the Vite proxy does.
FAKE_NODE = '''#!{python}
import json, os, signal, sys, time, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
runner, root, cache, envdir, port = sys.argv[1:]
backend = os.environ["FRENCH_HUB_URL"]
probe = {probe!r}
open(os.path.join(probe, "web.pid"), "w").write(str(os.getpid()))
with open(os.path.join(probe, "web.env"), "w") as fh:
    json.dump({{"env": dict(os.environ), "argv": sys.argv[1:]}}, fh)
flag = os.path.join(probe, "web-port-taken-once")
if os.path.exists(flag):
    os.remove(flag)
    print("Error: Port %s is already in use" % port, flush=True)
    sys.exit(1)
if os.path.exists(os.path.join(probe, "web-fails")):
    print("Error: the workbench configuration is broken", flush=True)
    sys.exit(1)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        slow = os.path.join(probe, "web-slow-once")
        if os.path.exists(slow):  # Vite's first page on a busy machine
            os.remove(slow)
            time.sleep(7)
        if self.path.startswith("/api/"):
            with urllib.request.build_opener(urllib.request.ProxyHandler({{}})).open(backend + self.path[4:]) as r:
                raw = r.read()
        else:
            raw = b"<div id=root></div>"
        self.send_response(200)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


import subprocess
helper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)", os.path.join(probe, "helper")])
open(os.path.join(probe, "helper.pid"), "w").write(str(helper.pid))
srv = ThreadingHTTPServer(("127.0.0.1", int(port)), H)
signal.signal(signal.SIGTERM, lambda *a: os._exit(0))
print("FLH_TRYOUT_VITE_READY", flush=True)
srv.serve_forever()
'''


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return True


def left_over(directory):
    """PIDs whose command line names a file under directory (Linux)."""
    found = []
    for name in os.listdir("/proc") if os.path.isdir("/proc") else []:
        if name.isdigit():
            with contextlib.suppress(OSError):
                with open(f"/proc/{name}/cmdline", "rb") as fh:
                    if os.fsencode(directory + os.sep) in fh.read():
                        found.append(int(name))
    return found


def wait_for(what, pred, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if pred():
            return
        time.sleep(0.05)
    raise AssertionError(f"timed out waiting for {what}")


@contextlib.contextmanager
def fake_api(state=None):
    ns = {}
    exec(FAKE_API, ns)
    state = state or ns["new_state"]()
    srv = ThreadingHTTPServer(("127.0.0.1", 0), ns["handler"](state))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{srv.server_address[1]}", state
    finally:
        srv.shutdown()
        srv.server_close()


def writes(state):
    return [e for e in state["log"] if e["method"] != "GET"]


def run_seed(mod, url):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = mod.main([url])
    return code, out.getvalue(), err.getvalue()


class SeedBoundary(unittest.TestCase):
    def setUp(self):
        self.seed = load("tryout_seed")

    def test_only_127_0_0_1_is_ever_addressed(self):
        refused = ["http://example.invalid:8000", "http://192.168.1.20:8000", "http://10.0.0.5", "http://0.0.0.0:8000",
                   "http://localhost:8000", "http://[::1]:8000", "http://127.0.0.1@example.invalid:8000",
                   "http://user@127.0.0.1:8000", "https://127.0.0.1:8000", "http://127.0.0.1.example.invalid:8000",
                   "http://127.0.0.1:8000/api", "http://127.0.0.1:8000?x=1", "http://127.0.0.1", "127.0.0.1:8000"]
        boom = AssertionError("a refused address must not be contacted")
        with mock.patch("socket.socket.connect", side_effect=boom), mock.patch("socket.create_connection", side_effect=boom), \
                mock.patch("subprocess.run", side_effect=boom), mock.patch("subprocess.Popen", side_effect=boom):
            for url in refused:
                with self.subTest(url=url):
                    code, _, err = run_seed(self.seed, url)
                    self.assertEqual(code, 2)
                    self.assertIn("refused", err)

    def test_a_server_that_holds_anything_is_refused_before_any_write(self):
        cases = [("data", "/entries"), ("data", "/concepts"), ("data", "/listening/materials"), ("data", "/reading/lessons"),
                 ("data", "/writing/tasks"), ("data", "/exam/sessions"), ("history", "notebook_items"), ("history", "speaking_takes")]
        for where, key in cases:
            with self.subTest(key=key), fake_api() as (url, state):
                if where == "data":
                    state["data"][key].append({"id": 1})
                else:
                    state["history"][key] = 1
                code, _, err = run_seed(self.seed, url)
                self.assertEqual(code, 2)
                self.assertIn("empty", err)
                self.assertEqual(writes(state), [])

    def test_an_unreadable_emptiness_answer_is_refused(self):
        with fake_api() as (url, state):
            state["data"]["/writing/tasks"] = None  # not a list: it proves nothing about being empty
            code, _, err = run_seed(self.seed, url)
            self.assertEqual(code, 2, err)
            self.assertEqual(writes(state), [])

    def test_seeds_every_sample_through_the_api_and_ignores_proxy_settings(self):
        with fake_api() as (url, state), fake_api() as (proxy, proxied):
            env = {"http_proxy": proxy, "HTTP_PROXY": proxy, "ALL_PROXY": proxy, "no_proxy": "", "NO_PROXY": ""}
            with mock.patch.dict(os.environ, env):
                code, out, err = run_seed(self.seed, url)
            self.assertEqual(code, 0, out + err)
            self.assertEqual(proxied["log"], [], "the seed went through a proxy")
            self.assertEqual({e["host"] for e in state["log"]}, {"127.0.0.1"})
            posted = [e["path"] for e in writes(state)]
            self.assertIn("/listening/scripts/ls-wb1-u05", posted)  # review_today/seed.py
            self.assertIn("/listening/scripts/ls-wb1-u01", posted)
            self.assertIn("/reading/lessons", posted)
            self.assertIn("/writing/tasks", posted)
            self.assertIn("/speaking/prompts/sp-invitation-reponse", posted)
            questions = [e["body"] for e in writes(state) if e["path"] == "/captures" and e["body"]["capture_id"].startswith("tryout-")]
            self.assertGreaterEqual(len(questions), 3)
            for q in questions:
                self.assertRegex(q["original_input"], "[一-鿿]")
                self.assertRegex(q["original_input"], "[a-zA-Z]{3}")
                self.assertNotIn("source_ref", q)
            self.assertFalse([p for p in posted if p.endswith(("/exercises", "/feedback", "/transcriptions", "/analysis", "/extractions", "/pull"))
                              and not p.startswith("/speaking/prompts/")], "a route that would ask a provider")

    def test_a_redirect_is_not_followed(self):
        class Redirect(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", "http://example.invalid/")
                self.send_header("Content-Length", "0")
                self.end_headers()

        srv = ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            code, out, err = run_seed(self.seed, f"http://127.0.0.1:{srv.server_address[1]}")
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertNotEqual(code, 0)
        self.assertIn("302", out + err)


class ReusedSeed(unittest.TestCase):
    def test_a_redirect_met_by_the_reused_seed_is_not_followed(self):
        seed = load("tryout_seed")
        with fake_api() as (other, elsewhere):
            ns = {}
            exec(FAKE_API, ns)
            state = ns["new_state"]()

            class H(ns["handler"](state)):
                def go(self):
                    if self.command == "POST" and self.path == "/listening/scripts/ls-wb1-u05":
                        self.send_response(302)
                        self.send_header("Location", other + "/elsewhere")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return None
                    return super().go()
                do_GET = do_POST = do_PUT = go

            srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            try:
                code, _, _ = run_seed(seed, f"http://127.0.0.1:{srv.server_address[1]}")
            finally:
                srv.shutdown()
                srv.server_close()
            self.assertEqual(elsewhere["log"], [], "the redirect was followed")
            self.assertEqual(code, 1)


@unittest.skipIf(os.name == "nt", "process groups and signals are POSIX here")
class Stopping(unittest.TestCase):
    def setUp(self):
        self.t = load("tryout")
        self.d = os.path.realpath(tempfile.mkdtemp(prefix="tryout-stop-"))
        self.addCleanup(shutil.rmtree, self.d, ignore_errors=True)

    def test_a_signal_met_while_held_waits_and_then_stops(self):
        s = self.t.Signals()
        inside = []
        with self.assertRaises(self.t.Stop):
            with s.hold():
                s.handle()  # would raise Stop right here if it were not held
                with s.hold():
                    pass  # the inner release must not let it through: the outer hold is still open
                inside.append("held")
        self.assertEqual(inside, ["held"], "the stop was raised before the hold ended")

    def test_a_signal_met_while_a_process_is_being_started_is_not_lost_before_it_is_recorded(self):
        signals = self.t.Signals()
        instance = self.t.Instance(self.d, signals, "go", "node")
        started = []

        class Starting:  # the signal arrives after the process exists but before start() has recorded it
            def __init__(self, *args):
                started.append(self)
                signals.handle()

        with mock.patch.object(self.t, "Child", Starting):
            with self.assertRaises(self.t.Stop):
                instance.start("server", ["x"], self.d, {})
        self.assertEqual(instance.children, started, "the process was started but is not on the list that cleanup stops")

    def test_a_process_helpers_stop_with_it(self):
        pidfile = os.path.join(self.d, "helper.pid")
        code = ("import subprocess, sys, time\n"
                "h = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])\n"
                f"open({pidfile!r}, 'w').write(str(h.pid))\n"
                "time.sleep(120)\n")
        child = self.t.Child("fake", [sys.executable, "-c", code], self.d, dict(os.environ), os.path.join(self.d, "log"))
        def written():
            with contextlib.suppress(OSError):
                with open(pidfile) as fh:
                    return fh.read()
            return ""

        wait_for("the helper to start", written)
        helper = int(written())
        self.assertTrue(alive(helper))
        child.stop()
        self.assertIsNotNone(child.proc.poll())
        wait_for("the helper to stop", lambda: not alive(helper), 10)


class Ports(unittest.TestCase):
    def setUp(self):
        self.t = load("tryout")

    def test_a_taken_port_is_replaced(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen()
            taken = s.getsockname()[1]
            self.assertFalse(self.t.port_is_free(taken))
            got = self.t.choose_port(taken)
        self.assertNotEqual(got, taken)
        self.assertTrue(self.t.port_is_free(got))

    def test_a_wildcard_listener_counts_as_taken(self):
        with socket.socket() as s:
            s.bind(("0.0.0.0", 0))
            s.listen()
            self.assertFalse(self.t.port_is_free(s.getsockname()[1]))

    def test_a_free_requested_port_is_kept(self):
        p = free_port()
        self.assertEqual(self.t.choose_port(p), p)

    def test_the_usual_service_ports_are_never_chosen(self):
        for p in (8080, 5173):
            self.assertIn(p, self.t.RESERVED_PORTS)
        fake = iter([8080, 5173, 41234])
        with mock.patch.object(self.t, "ephemeral_port", lambda: next(fake)):
            self.assertEqual(self.t.choose_port(0), 41234)

    def test_only_the_server_started_here_passes_the_identity_probe(self):
        with fake_api() as (url, state):  # answers any Host name: not a server this run configured
            self.assertFalse(self.t.is_our_server(url, "flh-tryout-abc.invalid"))
            state["allowed_hosts"] = {"127.0.0.1"}  # another FLH: refuses the name
            self.assertFalse(self.t.is_our_server(url, "flh-tryout-abc.invalid"))
            state["allowed_hosts"] = {"127.0.0.1", "flh-tryout-abc.invalid"}
            self.assertTrue(self.t.is_our_server(url, "flh-tryout-abc.invalid"))


@unittest.skipUnless(os.name == "posix", "the fake go and node are POSIX scripts")
class Command(unittest.TestCase):
    def setUp(self):
        self.d = os.path.realpath(tempfile.mkdtemp(prefix="tryout-test-"))
        self.repo, self.bin, self.tmp, self.probe = (os.path.join(self.d, n) for n in ("repo", "bin", "tmp", "probe"))
        for p in (self.bin, self.tmp, self.probe):
            os.makedirs(p)
        for rel in COPIED:
            os.makedirs(os.path.dirname(os.path.join(self.repo, rel)), exist_ok=True)
            shutil.copy(os.path.join(REPO, rel), os.path.join(self.repo, rel))
        shutil.copy(os.path.join(REPO, "go.mod"), self.repo)
        os.makedirs(os.path.join(self.repo, "web", "node_modules", "vite"))
        with open(os.path.join(self.repo, "web", "node_modules", "vite", "package.json"), "w") as fh:
            fh.write("{}")
        with open(os.path.join(self.repo, ".env"), "w") as fh:
            fh.write("AI_PROVIDER=openai\n")
        server = FAKE_SERVER.format(python=sys.executable, api=FAKE_API, probe=self.probe)
        self.script("go", FAKE_GO.format(python=sys.executable, probe=self.probe, server=server))
        self.script("node", FAKE_NODE.format(python=sys.executable, probe=self.probe))
        self.procs = []

    def tearDown(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
                p.wait()
            p.stdout.close()
        for pid in left_over(self.d):  # only after a failed test: nothing of this directory survives
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGKILL)
        shutil.rmtree(self.d, ignore_errors=True)

    def script(self, name, body):
        p = os.path.join(self.bin, name)
        with open(p, "w") as fh:
            fh.write(body)
        os.chmod(p, 0o755)

    def pid(self, name):
        try:
            with open(os.path.join(self.probe, name)) as fh:
                return int(fh.read())
        except (OSError, ValueError):
            return None

    def env(self, **extra):
        e = dict(os.environ)
        e.update(PATH=self.bin + os.pathsep + e.get("PATH", ""), TMPDIR=self.tmp, PYTHONDONTWRITEBYTECODE="1")
        e.update(extra)
        return e

    def start(self, *args, hup=signal.SIG_DFL, cwd=None, **extra):
        # The child's SIGHUP disposition is set here, never inherited: a test run started under nohup (or from
        # a script that traps HUP) would otherwise hand tryout.py an ignored SIGHUP, which it honours on purpose.
        p = subprocess.Popen([sys.executable, "-B", os.path.join(self.repo, "scripts", "release", "tryout.py"), *args],
                             cwd=cwd or self.d, env=self.env(**extra), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                             encoding="utf-8", errors="replace", start_new_session=True,
                             preexec_fn=lambda: signal.signal(signal.SIGHUP, hup))
        self.procs.append(p)
        self.lines = []
        t = threading.Thread(target=lambda: self.lines.extend(iter(p.stdout.readline, "")), daemon=True)
        t.start()
        self.reader = t
        return p

    def output(self):
        return "".join(self.lines)

    def ready(self, p):
        wait_for("the ready line", lambda: "Press Ctrl-C" in self.output() or p.poll() is not None)
        self.assertIsNone(p.poll(), self.output())

    def finish(self, p, code):
        self.assertEqual(p.wait(timeout=30), code, self.output())
        self.reader.join(timeout=10)

    def assert_nothing_left(self):
        for name in ("server.pid", "web.pid", "helper.pid"):
            pid = self.pid(name)
            if pid:
                wait_for(f"{name} to exit", lambda: not alive(pid), 10)
        self.assertEqual(os.listdir(self.tmp), [], "the temporary directory is still there")
        wait_for("every process of this run to exit", lambda: not left_over(self.d), 10)

    def test_missing_node_modules_exits_2_and_starts_nothing(self):
        shutil.rmtree(os.path.join(self.repo, "web", "node_modules"))
        p = self.start()
        self.finish(p, 2)
        self.assertIn("npm ci", self.output())
        self.assertEqual(os.listdir(self.probe), [], "a process was started")
        self.assertEqual(os.listdir(self.tmp), [])
        self.assertFalse(os.path.exists(os.path.join(self.repo, "web", "node_modules")), "it must not install anything")

    def test_ctrl_c_stops_both_processes_and_deletes_the_directory(self):
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT):
            with self.subTest(signal=sig.name):
                p = self.start()
                self.ready(p)
                server, web = self.pid("server.pid"), self.pid("web.pid")
                self.assertTrue(alive(server) and alive(web))
                self.assertEqual(len(os.listdir(self.tmp)), 1)
                p.send_signal(sig)
                self.finish(p, 0)
                self.assert_nothing_left()
                for name in os.listdir(self.probe):
                    os.remove(os.path.join(self.probe, name))

    def test_a_hang_up_that_the_caller_ignores_is_ignored_and_the_other_signals_still_stop_it(self):
        p = self.start(hup=signal.SIG_IGN)  # as under nohup
        self.ready(p)
        server, web = self.pid("server.pid"), self.pid("web.pid")
        p.send_signal(signal.SIGHUP)
        time.sleep(1)
        self.assertIsNone(p.poll(), "SIGHUP stopped a run that was started with hang-ups ignored")
        self.assertTrue(alive(server) and alive(web))
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        self.assert_nothing_left()

    def test_one_process_dying_stops_the_other_and_deletes_the_directory(self):
        for victim, other in (("server.pid", "web.pid"), ("web.pid", "server.pid")):
            with self.subTest(victim=victim):
                p = self.start()
                self.ready(p)
                survivor = self.pid(other)
                os.kill(self.pid(victim), signal.SIGKILL)
                self.finish(p, 1)
                self.assertIn("exited", self.output())
                wait_for("the other process", lambda: not alive(survivor), 10)
                self.assert_nothing_left()

    def test_a_workbench_that_cannot_start_leaves_nothing(self):
        open(os.path.join(self.probe, "web-fails"), "w").close()
        p = self.start()
        self.finish(p, 1)
        self.assertIn("the workbench configuration is broken", self.output())
        self.assert_nothing_left()

    def test_a_console_that_cannot_show_chinese_still_gets_the_instructions(self):
        p = self.start(PYTHONIOENCODING="cp1252")  # redirected output on a Western Windows machine
        self.ready(p)
        self.assertIn("What you can try", self.output())
        self.assertIn("Have I asked this before?", self.output())
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        self.assert_nothing_left()

    def test_a_slow_first_page_is_waited_for(self):
        open(os.path.join(self.probe, "web-slow-once"), "w").close()
        p = self.start()
        self.ready(p)
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        self.assert_nothing_left()

    def test_the_server_gets_no_providers_no_dotenv_and_a_temporary_database(self):
        p = self.start(OPENAI_API_KEY="sentinel-openai", ANTHROPIC_API_KEY="sentinel-anthropic", AI_PROVIDER="openai",
                       WRITING_PROVIDER="anthropic", FLH_AUTH_MODE="password", FLH_MIGRATE="apply", DB_PATH="/nonexistent/app.db",
                       VITE_FLH_PUBLIC_DEMO="1", GOPROXY="https://proxy.example.invalid")
        self.ready(p)
        with open(os.path.join(self.probe, "server.env")) as fh:
            seen = json.load(fh)
        env = seen["env"]
        self.assertEqual([k for k in env if "KEY" in k or "TOKEN" in k or k.startswith(("FLH_AUTH", "FLH_MIGRATE", "OPENAI", "ANTHROPIC"))], [])
        self.assertEqual(env["AI_PROVIDER"], "rule-based")
        for name in ("EXTRACTOR", "SUGGESTION", "LISTENING", "READING", "WRITING", "SPEAKING", "SPEAKING_TRANSCRIPTION", "EMBEDDING"):
            self.assertEqual(env[name + "_PROVIDER"], "disabled", name)
        for name in ("SEMANTIC_SEARCH", "LISTENING_PLAYLIST_SOURCE", "LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY"):
            self.assertEqual(env[name], "disabled", name)
        self.assertEqual(env["LISTEN_HOST"], "127.0.0.1")
        self.assertNotIn(int(env["PORT"]), (8080, 5173))
        self.assertTrue(env["DB_PATH"].startswith(self.tmp + os.sep), env["DB_PATH"])
        self.assertTrue(seen["cwd"].startswith(self.tmp + os.sep), "the server must not read the repository's .env")
        with open(os.path.join(self.probe, "web.env")) as fh:
            web = json.load(fh)
        self.assertNotIn("VITE_FLH_PUBLIC_DEMO", web["env"])
        self.assertNotIn("OPENAI_API_KEY", web["env"])
        self.assertEqual(web["env"]["FRENCH_HUB_URL"], f"http://127.0.0.1:{env['PORT']}")
        _, root, cache, envdir, port = web["argv"]
        self.assertTrue(cache.startswith(self.tmp) and envdir.startswith(self.tmp), "Vite writes outside the temporary directory")
        # A browser write through the workbench proxy is only accepted from a trusted origin.
        self.assertIn(f"http://127.0.0.1:{port}", env["HTTP_TRUSTED_ORIGINS"].split(","))
        self.assertIn(f"http://127.0.0.1:{port}/", self.output())
        with open(os.path.join(self.probe, "go.args")) as fh:
            args, goproxy, toolchain = fh.read().split("\n")
        self.assertIn("./cmd/server", args)
        self.assertEqual(goproxy, "off")
        self.assertRegex(toolchain, r"^go\d+\.\d+\.\d+$")
        with open(os.path.join(self.probe, "requests.jsonl")) as fh:
            hosts = {json.loads(line)["host"] for line in fh}
        # 127.0.0.1, this run's own name, and the unlisted name the identity probe expects a 403 for.
        unexpected = hosts - {"127.0.0.1"} - set(env["HTTP_ALLOWED_HOSTS"].split(","))
        self.assertEqual([h for h in unexpected if not h.startswith("flh-tryout-other-")], [])
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        self.assert_nothing_left()

    def test_a_taken_port_is_replaced_and_said_so(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen()
            taken = s.getsockname()[1]
            p = self.start("--port", str(taken))
            self.ready(p)
            self.assertIn(f"port {taken} is in use", self.output())
            self.assertNotIn(f"http://127.0.0.1:{taken}/", self.output())
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)

    def test_a_workbench_that_loses_its_port_is_started_again_on_another(self):
        open(os.path.join(self.probe, "web-port-taken-once"), "w").close()
        p = self.start()
        self.ready(p)
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        self.assert_nothing_left()

    def test_reserved_port_is_refused(self):
        p = self.start("--port", "8080")
        self.finish(p, 2)
        self.assertEqual(os.listdir(self.probe), [])

    def test_keep_leaves_the_directory_but_no_process(self):
        keep = os.path.join(self.d, "kept")
        p = self.start("--keep", keep)
        self.ready(p)
        pids = [self.pid("server.pid"), self.pid("web.pid")]
        p.send_signal(signal.SIGINT)
        self.finish(p, 0)
        for pid in pids:
            wait_for("a process to exit", lambda: not alive(pid), 10)
        self.assertTrue(os.path.exists(os.path.join(keep, "data", "app.db")))
        self.assertEqual(os.listdir(self.tmp), [])

    def test_an_empty_keep_is_refused_and_nothing_is_started(self):
        # Run from an empty directory outside the repository: "" resolves to the current directory, which
        # keep_directory() alone would accept. Only the explicit empty-name check refuses it.
        here = os.path.join(self.d, "empty-cwd")
        os.makedirs(here)
        for args in (["--keep", ""], ["--keep="]):
            with self.subTest(args=args):
                p = self.start(*args, cwd=here)
                self.finish(p, 2)
                self.assertIn("refused", self.output())
                self.assertEqual(os.listdir(self.probe), [])
                self.assertEqual(os.listdir(self.tmp), [])

    def test_keep_refuses_a_directory_with_content_or_inside_the_repository(self):
        used = os.path.join(self.d, "used")
        os.makedirs(used)
        with open(os.path.join(used, "app.db"), "w") as fh:
            fh.write("daily data")
        for target in (used, os.path.join(used, "app.db"), os.path.join(self.repo, "data"), self.repo):
            with self.subTest(target=target):
                p = self.start("--keep", target)
                self.finish(p, 2)
                self.assertIn("refused", self.output())
                self.assertEqual(os.listdir(self.probe), [])
        with open(os.path.join(used, "app.db")) as fh:
            self.assertEqual(fh.read(), "daily data")
        self.assertFalse(os.path.exists(os.path.join(self.repo, "data")))


if __name__ == "__main__":
    unittest.main()
