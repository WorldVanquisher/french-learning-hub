#!/usr/bin/env python3
"""Try FLH on a throwaway local instance with sample data (Linux, macOS, Windows; standard library).

    python3 -B scripts/release/tryout.py [--keep DIR] [--port N]

Builds the server with `go build`, starts it on a free 127.0.0.1 port over a new database in a
temporary directory with every provider off, starts the Vite workbench in front of it, saves
synthetic samples through the HTTP API (tryout_seed.py) and prints the address. Ctrl-C stops both
processes and deletes the directory.

  --port N    the workbench port; another free one is used when N is taken (8080 and 5173 are
              refused: they belong to the daily and development instances)
  --keep DIR  use DIR (new or empty, outside the repository) and leave it afterwards

Needs go, node and web/node_modules (`cd web && npm ci`; nothing is installed for you). Nothing is
downloaded: Go modules and the pinned toolchain must already be on this machine. The server gets a
fixed environment, so no setting, key or .env of yours reaches it. It does not touch data/, a daily
instance or Docker. If this program itself is killed with SIGKILL (or Task Manager), its two child
processes and the directory stay behind.

Exit: 0 stopped by you; 1 something failed (the log tail is printed); 2 refused or a requirement is
missing.
"""
import argparse
import contextlib
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tryout_seed  # noqa: E402

REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
WEB = os.path.join(REPO, "web")
WINDOWS = os.name == "nt"
# 8080: the daily instance and `make run`; 5173: `npm run dev`; 8765: the local transcription service.
RESERVED_PORTS = frozenset({8080, 5173, 8765})
START_ATTEMPTS = 5
VITE_READY = "FLH_TRYOUT_VITE_READY"
PORT_TAKEN = re.compile(r"already in use|Only one usage of each socket address", re.I)
# The only inherited variables the server and the workbench see.
PASSED_THROUGH = ("PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "LANG", "LC_ALL", "LC_CTYPE", "TZ")
PROVIDERS_OFF = {
    "AI_PROVIDER": "rule-based",  # local rules; there is no "disabled" analyzer
    **{f"{name}_PROVIDER": "disabled" for name in
       ("EXTRACTOR", "SUGGESTION", "LISTENING", "READING", "WRITING", "SPEAKING", "SPEAKING_TRANSCRIPTION", "EMBEDDING")},
    "SEMANTIC_SEARCH": "disabled", "LISTENING_PLAYLIST_SOURCE": "disabled", "LISTENING_AUTO_PREPARE": "disabled",
    "LISTENING_NOTIFY": "disabled",
}
# Vite's own CLI cannot move its cache out of web/node_modules, so the dev server is started through
# its API. The last line is printed only after this process itself is listening.
VITE_RUNNER = """import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, cacheDir, envDir, port] = process.argv.slice(2);
const { createServer } = await import(pathToFileURL(join(root, "node_modules", "vite", "dist", "node", "index.js")).href);
let ready = false, stopped = false;  // dying while the config loads would leave Vite's temporary file in web/
process.on("SIGTERM", () => { if (ready) process.exit(0); stopped = true; });
const server = await createServer({
  root, configFile: join(root, "vite.config.ts"), cacheDir, envDir, clearScreen: false,
  server: { host: "127.0.0.1", port: Number(port), strictPort: true, open: false },
});
if (stopped) process.exit(0);
await server.listen();
ready = true;
console.log("%s");
""" % VITE_READY

TRY = """
What you can try (all text is synthetic; every AI provider is off):
  Review Today      #/today      one listening mistake marked to retry and one Speaking take
  Learning Records  #/records    Chinese-French sample questions; type "parler le japonais" in the
                                 question box, then "Have I asked this before?"
  Mistake Notebook  #/notebook   two saved listening mistakes; retry the marked one
  Listening         #/listening  two authored scripts (units 1 and 5); read-aloud and dictation
                                 need a French voice installed for your browser
  Reading           #/reading    one short passage; authored examples can be imported
  Writing           #/writing    one task; write and revise drafts
  Speaking          #/speaking   one started exercise with a typed transcript
AI feedback, extraction and exercise generation report that they are not enabled."""


class Stop(BaseException):
    """A signal asked us to stop."""


class Signals:
    """The first stop signal raises Stop; later ones are ignored so that cleanup finishes. While
    held (between starting a process and recording it) the signal waits."""

    def __init__(self):
        self.held, self.pending, self.done = 0, False, False

    def install(self):
        for name in ("SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "SIGBREAK"):
            if not hasattr(signal, name) or (name == "SIGHUP" and signal.getsignal(signal.SIGHUP) == signal.SIG_IGN):
                continue  # under nohup the caller asked for hang-ups to be ignored
            signal.signal(getattr(signal, name), self.handle)

    def handle(self, *_):
        if self.done:
            return
        if self.held:
            self.pending = True
            return
        self.done = True
        raise Stop()

    @contextlib.contextmanager
    def hold(self):
        self.held += 1
        try:
            yield
        finally:
            self.held -= 1
        if self.pending and not self.held and not self.done:
            self.done = True
            raise Stop()


def say(text="", error=False):
    with contextlib.suppress(OSError, ValueError):  # a closed terminal must not stop the cleanup
        print(text, file=sys.stderr if error else sys.stdout, flush=True)


class Failed(Exception):
    pass


class Child:
    """One started process, in its own group so that its helpers stop with it."""

    def __init__(self, name, argv, cwd, env, log):
        self.name, self.log = name, log
        group = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {"start_new_session": True}
        with open(log, "wb") as out:
            self.proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, **group)

    def output(self):
        try:
            with open(self.log, encoding="utf-8", errors="replace") as fh:
                return fh.read()
        except OSError:
            return ""

    def tail(self, lines=25):
        return "\n".join("    " + line for line in self.output().splitlines()[-lines:])

    def signal_group(self, force):
        if WINDOWS:
            if self.proc.poll() is None:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(self.proc.pid)], capture_output=True, check=False)
            return
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(self.proc.pid, signal.SIGKILL if force else signal.SIGTERM)

    def stop(self):
        if self.proc.poll() is None:
            self.signal_group(force=False)
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.proc.wait(timeout=8)
        self.signal_group(force=True)  # also anything it started that outlived it
        with contextlib.suppress(subprocess.TimeoutExpired):
            self.proc.wait(timeout=5)
        if self.proc.poll() is None:
            say(f"warning: the {self.name} process {self.proc.pid} did not stop", error=True)


def port_is_free(port):
    with socket.socket() as probe:
        probe.settimeout(0.5)
        if probe.connect_ex(("127.0.0.1", port)) == 0:  # Windows lets bind succeed beside a wildcard listener
            return False
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def ephemeral_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def choose_port(requested, avoid=()):
    """requested when it is free, otherwise (or for 0) a free port that is not reserved."""
    if requested and requested not in RESERVED_PORTS and requested not in avoid and port_is_free(requested):
        return requested
    for _ in range(50):
        port = ephemeral_port()
        if port not in RESERVED_PORTS and port not in avoid and port != requested:
            return port
    raise Failed("no free port on 127.0.0.1")


def status_of(url, host=None, timeout=5):
    req = urllib.request.Request(url, headers={"Host": host} if host else {})
    try:
        with tryout_seed.opener().open(req, timeout=timeout) as resp:
            resp.read()
            return resp.status
    except urllib.error.HTTPError as e:
        with e:
            return e.code
    except OSError:
        return None


def is_our_server(base, name):
    """True only for the server this run configured: it accepts the random Host name we gave it and
    refuses another. Whatever else may hold the port does not do both."""
    other = "flh-tryout-other-" + secrets.token_hex(8) + ".invalid"
    return status_of(base + "/readyz", name) == 200 and status_of(base + "/readyz", other) == 403


def wait_until(child, ready, seconds):
    """True when ready; False when the child exited first."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if child.proc.poll() is not None:
            return False
        if ready():
            return True
        time.sleep(0.1)
    raise Failed(f"the {child.name} was not ready after {seconds} s:\n{child.tail()}")


def child_env(instance):
    env = {k: v for k, v in os.environ.items() if k.upper() in PASSED_THROUGH}
    tmp = os.path.join(instance, "tmp")
    env.update(HOME=instance, USERPROFILE=instance, TMPDIR=tmp, TEMP=tmp, TMP=tmp, NO_PROXY="*", no_proxy="*")
    return env


def go_version():
    with open(os.path.join(REPO, "go.mod"), encoding="utf-8") as fh:
        found = re.search(r"^go (\d+\.\d+\.\d+)$", fh.read(), re.M)
    return "go" + found.group(1) if found else None


class Instance:
    def __init__(self, directory, signals, go, node):
        self.dir, self.signals, self.go, self.node = directory, signals, go, node
        self.children = []
        for name in ("data", "logs", "tmp", "vite-cache", "vite-env"):
            os.makedirs(os.path.join(directory, name), exist_ok=True)

    def start(self, name, argv, cwd, env):
        with self.signals.hold():
            child = Child(name, argv, cwd, env, os.path.join(self.dir, "logs", name + ".log"))
            self.children.append(child)
        return child

    def drop(self, child):
        child.stop()
        self.children.remove(child)

    def stop(self):
        for child in reversed(self.children):
            child.stop()
        self.children = []

    def build(self):
        say("building the server (go build)…")
        binary = os.path.join(self.dir, "flh-tryout-server" + (".exe" if WINDOWS else ""))
        scratch = os.path.join(self.dir, "tmp")  # an interrupted build leaves its work files behind: keep them here
        env = dict(os.environ, GOPROXY="off", GOFLAGS="-mod=readonly", GOWORK="off", GOTMPDIR=scratch, TMPDIR=scratch)
        if go_version():
            env["GOTOOLCHAIN"] = go_version()
        child = self.start("build", [self.go, "build", "-buildvcs=false", "-o", binary, "./cmd/server"], REPO, env)
        while child.proc.poll() is None:  # a plain wait() cannot be interrupted by Ctrl-C on Windows
            time.sleep(0.1)
        if child.proc.returncode != 0:
            raise Failed(f"go build failed:\n{child.tail()}")
        self.drop(child)
        return binary

    def serve(self, binary, requested_port):
        """Start the server and the workbench; return (server base URL, workbench port)."""
        runner = os.path.join(self.dir, "vite-runner.mjs")
        with open(runner, "w", encoding="utf-8") as fh:
            fh.write(VITE_RUNNER)
        wanted = requested_port
        for _ in range(START_ATTEMPTS):
            web_port = choose_port(wanted)
            if wanted and web_port != wanted:
                say(f"port {wanted} is in use; using {web_port}")
            api_port = choose_port(0, avoid=(web_port,))
            base = f"http://127.0.0.1:{api_port}"
            name = "flh-tryout-" + secrets.token_hex(8) + ".invalid"
            env = child_env(self.dir)
            env.update(PROVIDERS_OFF, LISTEN_HOST="127.0.0.1", PORT=str(api_port), DB_PATH=os.path.join(self.dir, "data", "app.db"),
                       HTTP_ALLOWED_HOSTS=name,
                       HTTP_TRUSTED_ORIGINS=f"http://127.0.0.1:{web_port},http://localhost:{web_port}")
            server = self.start("server", [binary], self.dir, env)
            if not wait_until(server, lambda: is_our_server(base, name), 60):
                if PORT_TAKEN.search(server.output()):
                    self.drop(server)
                    continue
                raise Failed(f"the server exited during startup:\n{server.tail()}")
            env = child_env(self.dir)
            env["FRENCH_HUB_URL"] = base
            web = self.start("workbench", [self.node, runner, WEB, os.path.join(self.dir, "vite-cache"),
                                           os.path.join(self.dir, "vite-env"), str(web_port)], self.dir, env)
            if not wait_until(web, lambda: VITE_READY in web.output(), 90):
                if PORT_TAKEN.search(web.output()):
                    say(f"port {web_port} is in use; trying another")
                    self.drop(web)
                    self.drop(server)
                    wanted = 0
                    continue
                raise Failed(f"the workbench exited during startup:\n{web.tail()}")
            front = f"http://127.0.0.1:{web_port}"
            for path in ("/", "/api/healthz"):  # Vite's first answer can take a while on a busy machine
                status = status_of(front + path, timeout=90)
                if status != 200:
                    raise Failed(f"the workbench answered {status or 'nothing'} to {path}:\n{web.tail()}")
            return base, web_port
        raise Failed(f"no usable port after {START_ATTEMPTS} attempts")

    def watch(self):
        while True:
            for child in self.children:
                code = child.proc.poll()
                if code is not None:
                    raise Failed(f"the {child.name} exited (status {code}); stopping the rest:\n{child.tail()}")
            time.sleep(0.3)


def keep_directory(path):
    """The resolved --keep directory, or a Failed explaining why it is refused."""
    target = os.path.realpath(path)
    if os.path.normcase(target + os.sep).startswith(os.path.normcase(REPO + os.sep)):
        raise Failed("--keep must name a directory outside the repository")
    if os.path.exists(target) and (not os.path.isdir(target) or os.listdir(target)):
        raise Failed("--keep must name a new or empty directory: the try-out never opens an existing database")
    return target


def remove(directory):
    for attempt in range(20):
        try:
            shutil.rmtree(directory)
            return True
        except FileNotFoundError:
            return True
        except OSError as e:  # Windows holds files briefly after a process ends
            error = e
            time.sleep(0.25)
    say(f"warning: could not delete {directory}: {error}", error=True)
    return False


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--keep", metavar="DIR", help="use this new or empty directory and do not delete it")
    ap.add_argument("--port", type=int, default=0, metavar="N", help="workbench port (default: any free one)")
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):  # a redirected Windows console may not hold every character
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    try:
        if a.port and (not 0 < a.port < 65536 or a.port in RESERVED_PORTS):
            raise Failed(f"--port {a.port} is not allowed (1-65535, not {', '.join(map(str, sorted(RESERVED_PORTS)))})")
        if a.keep == "":
            raise Failed("--keep needs a directory name")
        keep = keep_directory(a.keep) if a.keep is not None else None
    except Failed as e:
        say(f"refused: {e}", error=True)
        return 2
    if not os.path.isfile(os.path.join(WEB, "node_modules", "vite", "package.json")):
        say("web/node_modules is missing. Install the workbench's packages first, then run this again:\n\n    cd web && npm ci", error=True)
        return 2
    go, node = shutil.which("go"), shutil.which("node")
    if not go or not node:
        say(f"refused: {' and '.join(n for n, p in (('go', go), ('node', node)) if not p)} not found on PATH", error=True)
        return 2

    signals = Signals()
    signals.install()
    directory = instance = None
    ready, code = False, 1
    try:
        with signals.hold():
            if keep:
                os.makedirs(keep, mode=0o700, exist_ok=True)
                directory = keep
            else:
                directory = tempfile.mkdtemp(prefix="flh-tryout-")
        instance = Instance(directory, signals, go, node)
        binary = instance.build()
        say("starting the server and the workbench on 127.0.0.1…")
        base, web_port = instance.serve(binary, a.port)
        say("saving the samples…")
        if tryout_seed.main([base]) != 0:
            raise Failed("the samples could not be saved (see above)")
        say(TRY)
        say(f"\nOpen  http://127.0.0.1:{web_port}/\nData  {directory} ({'kept' if keep else 'deleted'} when you stop)\n"
            "Press Ctrl-C to stop.")
        ready = True
        instance.watch()
    except Stop:
        code = 0 if ready else 1
        say("\nstopping…" if ready else "\ninterrupted before the instance was ready; cleaning up…")
    except (Failed, OSError) as e:
        say(f"failed: {e}", error=True)
    finally:
        signals.done = True
        if instance:
            instance.stop()
        if directory and keep:
            say(f"stopped; the data and logs are in {directory}")
        elif directory:
            if remove(directory):
                say("stopped; the temporary directory is deleted")
            else:
                code = 1
    return code


if __name__ == "__main__":
    sys.exit(main())
