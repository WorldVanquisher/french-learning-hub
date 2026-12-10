#!/usr/bin/env python3
"""Tests of the proxy renderer and the outside probe (standard library). nginx itself is not run."""
import http.server
import json
import os
import re
import subprocess
import sys
import threading
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_flh_invite as base  # noqa: E402

REPO = base.REPO
RENDER = os.path.join(HERE, "proxy", "render.py")
PROBE = os.path.join(HERE, "probe.py")


def directives(text):
    return [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith("#")]


class Render(base.Case):
    def render(self, *args, want=0):
        p = subprocess.run([sys.executable, "-B", RENDER, "--root", self.root] + list(args),
                           capture_output=True, text=True, env=self.env, timeout=30)
        self.assertEqual(p.returncode, want, p.stdout + p.stderr)
        return p

    def rendered(self):
        for name in ("alice", "bruno"):
            self.ok("new", name)
        out = os.path.join(self.tmp, "out")
        self.render("--out", out)
        with open(os.path.join(out, "flh-invite.conf")) as a, open(os.path.join(out, "cloudflared.yml")) as b:
            return a.read(), b.read()

    def test_each_host_reaches_only_its_own_port(self):
        nginx, tunnel = self.rendered()
        for name in ("alice", "bruno"):
            host = f"flh-{name}.vanquisher.world"
            block = nginx.split(f"# Instance {name}\n")[1].split("# Instance ")[0]
            self.assertIn(f"server_name {host};", block)
            self.assertEqual(re.findall(r"proxy_pass (\S+);", block), [f"http://127.0.0.1:{self.settings(name)['FLH_HOST_PORT']}"])
            self.assertIn(f"- hostname: {host}\n    service: http://127.0.0.1:18080", tunnel)
        self.assertTrue(tunnel.rstrip().endswith("- service: http_status:404"))
        self.assertNotIn("httpHostHeader", "".join(directives(tunnel)))
        self.assertNotRegex(nginx + tunnel, "@[A-Z]+@")
        for name in ("alice", "bruno"):
            with open(self.path(name, "auth", "password")) as fh:
                self.assertNotIn(fh.read().strip(), nginx + tunnel)

    def test_loopback_body_limit_rate_limit_and_private_logs(self):
        nginx, tunnel = self.rendered()
        lines = directives(nginx)
        listens = [d for d in lines if d.startswith("listen ")]
        self.assertEqual(len(listens), 3)
        self.assertTrue(all(d.startswith("listen 127.0.0.1:18080") for d in listens), listens)
        fmt = next(d for d in lines if d.startswith("log_format"))
        for private in ("$remote_addr", "$binary_remote_addr", "$request ", "$request_uri", "$args", "$query_string",
                        "$http_", "$realip", "$proxy_add"):
            self.assertNotIn(private, fmt)
        self.assertEqual(sum(d.startswith("access_log ") and d.endswith(" flh_invite;") for d in lines), 2)
        self.assertEqual({d for d in lines if d.startswith("error_log")}, {"error_log /dev/null crit;"})
        self.assertEqual(lines.count("set_real_ip_from 127.0.0.1;"), 2)
        self.assertIn("loglevel: fatal", tunnel)
        with open(os.path.join(HERE, "proxy", "flh-invite.logrotate")) as fh:
            rotate = fh.read()
        self.assertIn("/var/log/flh-invite/*.log", rotate)
        self.assertIn("maxage 14", rotate)
        self.assertEqual(lines.count("proxy_set_header X-Forwarded-For $remote_addr;"), 2)
        self.assertEqual(lines.count("limit_req zone=flh_invite burst=40 nodelay;"), 2)
        self.assertEqual(lines.count("client_max_body_size 12m;"), 2)
        self.assertEqual(lines.count("client_body_buffer_size 12m;"), 2)
        self.assertNotIn("limit_except", nginx)
        self.assertEqual(nginx.count("{"), nginx.count("}"))

    def test_proxy_limit_covers_the_largest_upload_the_server_accepts(self):
        with open(os.path.join(REPO, "internal", "domain", "speaking.go")) as fh:
            shift = int(re.search(r"MaxSpeakingAudioBytes = 8 << (\d+)", fh.read())[1])
        largest = ((8 << shift) // 3 + 1) * 4 + 4096 + 65536  # speakingAudioBodyLimit
        self.assertGreaterEqual(12 << 20, largest)

    def test_referrer_policy_leaves_the_sign_in_form_its_origin(self):
        # Under `no-referrer` a browser sends `Origin: null` with a form POST, which FLH refuses
        # (internal/transport/http/auth_boundary_test.go "null origin"), so nobody could sign in.
        nginx, _ = self.rendered()
        policies = [d for d in directives(nginx) if d.startswith("add_header Referrer-Policy ")]
        self.assertEqual(policies, ["add_header Referrer-Policy same-origin always;"] * 2)  # one per instance

    def test_the_invitation_gives_the_sign_in_address(self):
        # The workbench has no sign-in control (docs/RELEASE.md "Signing in").
        for name in ("invitation.zh-CN.md", "invitation.en.md"):
            with open(os.path.join(REPO, "docs", "invite", name)) as fh:
                self.assertIn("/api/auth/login", fh.read(), name)

    def test_refusals(self):
        self.render("--out", os.path.join(self.tmp, "o"), want=2)  # no instance
        self.ok("new", "alice")
        for listen in ("0.0.0.0:18080", "[::]:18080", "127.0.0.1:80", "127.0.0.1:8080",
                       "127.0.0.1:" + self.settings("alice")["FLH_HOST_PORT"]):
            self.render("--out", os.path.join(self.tmp, "o"), "--listen", listen, want=2)
        self.render("--out", self.tmp, want=2)  # exists
        meta = self.path("alice", "instance.json")
        with open(meta) as fh:
            doc = json.load(fh)
        doc["host"] = "a.example; } server { listen 0.0.0.0:80"
        with open(meta, "w") as fh:
            json.dump(doc, fh)
        self.render("--out", os.path.join(self.tmp, "o"), want=2)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "o")))


class Probe(unittest.TestCase):
    def serve(self, status):
        seen = []

        class H(http.server.BaseHTTPRequestHandler):
            def answer(self):
                seen.append((self.command, self.path))
                self.send_response(status)
                self.send_header("Content-Length", "0")
                self.end_headers()
            do_GET = do_POST = do_PUT = do_DELETE = answer

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_address[1]}", seen

    def probe(self, *args):
        return subprocess.run([sys.executable, "-B", PROBE] + list(args), capture_output=True, text=True, timeout=60)

    def test_sends_no_write_when_sign_in_is_off(self):
        url, seen = self.serve(200)
        p = self.probe(url, "--delay", "0")
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertEqual(seen, [("GET", "/entries")])
        self.assertIn("STOPPED", p.stderr)

    def test_reports_findings(self):
        url, seen = self.serve(401)  # refuses everything, also liveness and the foreign Origin
        p = self.probe(url, "--delay", "0")
        self.assertEqual(p.returncode, 1)
        self.assertIn("FINDING liveness", p.stderr)
        self.assertIn(("DELETE", "/vocabulary/1"), seen)

    def test_plain_http_only_on_loopback_and_no_path(self):
        for bad in ("http://flh.example.org", "ftp://x", "https://x.example/path"):
            self.assertEqual(self.probe(bad).returncode, 2, bad)


if __name__ == "__main__":
    unittest.main()
