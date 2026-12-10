#!/usr/bin/env python3
"""Outside check of one invited instance: nothing works without signing in (standard library).

  python3 -B scripts/invite/probe.py https://flh-alice.example.org
  python3 -B scripts/invite/probe.py http://127.0.0.1:18201 --host flh-alice.example.org

First asks anonymously for GET /entries; unless that answers 401 it stops, so that no write is ever
sent to an instance without sign-in. Then sends every private route of
docs/validation/R6-ROUTES.json (reads and writes, body {}) with no cookie and no token and expects
401, checks /healthz and /readyz, and checks that a write from a foreign Origin or a cross-site
browser request is refused with 403. With --host (a direct connection to the instance's port) it also
checks that another Host name gets 403. It never sends a password, so it uses up no sign-in attempt.
It reads and stores no learner data. Exit 0 all as expected, 1 a finding, 2 usage.
"""
import argparse
import http.client
import json
import os
import re
import ssl
import sys
import urllib.parse

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ROUTES = os.path.join(REPO, "docs", "validation", "R6-ROUTES.json")


def request(base, method, path, headers, body=None):
    u = urllib.parse.urlsplit(base)
    if u.scheme == "https":
        conn = http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=20, context=ssl.create_default_context())
    else:
        conn = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=20)
    try:
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        resp.read()
        return resp.status
    finally:
        conn.close()


def main(argv=None, pause=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("base")
    ap.add_argument("--host", help="the instance's public host name, when connecting straight to its port")
    ap.add_argument("--delay", type=float, default=0.15, help="seconds between requests (the proxy limits the rate)")
    a = ap.parse_args(argv)
    u = urllib.parse.urlsplit(a.base)
    if u.scheme not in ("http", "https") or not u.hostname or u.path not in ("", "/"):
        print("probe: BASE must be http(s)://host[:port]", file=sys.stderr)
        return 2
    if u.scheme == "http" and u.hostname not in ("127.0.0.1", "localhost", "::1"):
        print("probe: plain http is only probed on loopback; use https", file=sys.stderr)
        return 2
    import time
    host = a.host or u.netloc
    origin = f"https://{a.host}" if a.host else f"{u.scheme}://{u.netloc}"
    base_headers = {"Host": host, "Accept": "application/json"}
    results, findings = {}, []

    def check(label, want, method, path, extra=None, body=None):
        time.sleep(a.delay)
        headers = dict(base_headers, **(extra or {}))
        got = request(a.base, method, path, headers, body)
        results[label] = results.get(label, 0) + 1
        if got != want:
            findings.append(f"{label}: {method} {path} answered {got}, expected {want}")
        return got == want

    if not check("sign-in is on", 401, "GET", "/entries"):
        print("probe: STOPPED: an anonymous read did not answer 401; no write was sent.\n  " + findings[0], file=sys.stderr)
        return 1
    with open(ROUTES) as fh:
        routes = json.load(fh)["routes"]
    check("liveness", 200, "GET", "/healthz")
    check("readiness", 200, "GET", "/readyz")
    write = {"Origin": origin, "Content-Type": "application/json"}
    for r in routes:
        if r["public"]:
            continue
        path = re.sub(r"\{[^}]+\}", "1", r["path"])
        for prefix in ("", "/api"):
            if r["method"] == "GET":
                check("anonymous read refused", 401, "GET", prefix + path)
            else:
                check("anonymous write refused", 401, r["method"], prefix + path, write, b"{}")
    check("foreign Origin refused", 403, "POST", "/entries", dict(write, Origin="https://evil.example"), b"{}")
    check("foreign Origin refused", 403, "POST", "/auth/login", dict(write, Origin="https://evil.example"), b"{}")
    check("cross-site browser request refused", 403, "POST", "/entries",
          {"Sec-Fetch-Site": "cross-site", "Origin": "null", "Content-Type": "application/json"}, b"{}")
    check("form post refused", 415, "POST", "/entries",
          {"Origin": origin, "Content-Type": "application/x-www-form-urlencoded"}, b"a=1")
    if a.host:
        check("other Host refused", 403, "GET", "/healthz", {"Host": "evil.example"})
        check("other Host refused", 403, "POST", "/entries", dict(write, Host="evil.example"), b"{}")
    for label in sorted(results):
        print(f"{results[label]:>4}  {label}")
    for f in findings:
        print("FINDING " + f, file=sys.stderr)
    print(f"probe: {'OK' if not findings else str(len(findings)) + ' finding(s)'} ({sum(results.values())} requests)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
