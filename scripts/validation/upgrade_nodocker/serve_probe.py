#!/usr/bin/env python3
"""Start a server binary on a database for a few seconds, report /readyz, stop it.

    python3 -I -B serve_probe.py BINARY DB_PATH PORT [ENV=VALUE ...]

Prints the HTTP status and body of /readyz, then GET /entries status, and the server's own log lines
that mention migrations. The process is always terminated. Exit 0 when /readyz is 200.
Environment is minimal (PATH, PORT, DB_PATH, rule-based providers) plus the ENV=VALUE arguments.
"""
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


def get(url):
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            return r.status, r.read().decode()[:300]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]
    except Exception as e:  # not up yet
        return None, str(e)


def main():
    binary, db, port = sys.argv[1], sys.argv[2], sys.argv[3]
    with socket.socket() as probe_sock:  # a listener already on the port would answer /readyz in the server's place
        if probe_sock.connect_ex(("127.0.0.1", int(port))) == 0:
            print(f"port {port} is already in use; not starting {binary}")
            sys.exit(1)
    env = {"PATH": os.environ.get("PATH", ""), "PORT": port, "DB_PATH": db, "AI_PROVIDER": "rule-based", "EXTRACTOR_PROVIDER": "disabled"}
    env.update(a.split("=", 1) for a in sys.argv[4:])
    log = tempfile.TemporaryFile()
    p = subprocess.Popen([binary], env=env, stdout=log, stderr=subprocess.STDOUT)
    status = body = None
    try:
        for _ in range(40):
            if p.poll() is not None:
                break
            status, body = get(f"http://127.0.0.1:{port}/readyz")
            if status is not None:
                if p.poll() is not None:  # answered, but not by our (already exited) process
                    status = None
                break
            time.sleep(0.25)
        print(f"process: {'exited ' + str(p.returncode) if p.poll() is not None else 'running'}")
        print(f"/readyz: {status} {body}")
        if status == 200:
            print("/entries:", get(f"http://127.0.0.1:{port}/entries")[0])
            print("/mistake-notebook/items:", get(f"http://127.0.0.1:{port}/mistake-notebook/items")[0])
    finally:
        if p.poll() is None:
            p.terminate()
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
        log.seek(0)
        for line in log.read().decode(errors="replace").splitlines():
            if any(k in line.lower() for k in ("migrat", "refus", "warning", "error", "fatal")):
                print("log:", line[:300])
    sys.exit(0 if status == 200 else 1)


main()
