#!/usr/bin/env python3
"""FLH-160: where an invite instance may send requests. Standard library only.

An address in an instance's settings must not lead back to the operator's own machines. `up`, `upgrade`
and `restore` refuse every service address that is not https on a public host, with or without
--allow-ai. No test here resolves a name for real: the tool runs under a runner that replaces
socket.getaddrinfo with the table below, and a name that is not in the table fails to resolve.
"""
import json
import os
import re
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from test_flh_invite import REPO, TOOL, Case  # noqa: E402

PUBLIC4, PUBLIC6 = "93.184.216.34", "2606:4700:4700::1111"
DNS = {
    "api.openai.com": [PUBLIC4, PUBLIC6],
    "gateway.example.com": [PUBLIC4],
    "private.example.com": ["10.0.0.5"],
    "loop.example.com": ["127.0.0.1"],
    "loop6.example.com": ["::1"],
    "tail.example.com": ["100.100.1.1"],
    "tail6.example.com": ["fd7a:115c:a1e0::5"],
    "link.example.com": ["fe80::1%2"],
    "mapped.example.com": ["::ffff:192.168.0.1"],
    "mixed.example.com": [PUBLIC4, "192.168.1.2"],
    "mixed6.example.com": [PUBLIC4, "fd00::2"],
    "empty.example.com": [],
    "garbage.example.com": ["not-an-address"],
}

RUNNER = r"""
import json, os, runpy, socket, sys
table = json.loads(os.environ["FAKE_DNS"])
def getaddrinfo(host, port, *args, **kwargs):
    with open(os.environ["FAKE_DNS_LOG"], "a") as fh:
        fh.write(host + "\n")
    if any(len(label) > 63 for label in host.split(".")):
        raise UnicodeError("label too long")
    if host not in table:
        raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")
    return [(socket.AF_INET6 if ":" in a else socket.AF_INET, socket.SOCK_STREAM, 6, "", (a, port))
            for a in table[host]]
socket.getaddrinfo = getaddrinfo
tool = sys.argv[1]
sys.argv = sys.argv[1:]
runpy.run_path(tool, run_name="__main__")
"""

# (value written after OPENAI_BASE_URL=, a fragment of the reason)
NOT_PUBLIC = "not a public address"
NAME = "local or private host name"
NUMERIC = "numeric form"
HTTPS = "https://"
PLAIN = "plain https:// URL"
RESOLVES = "resolves to an address that is not public"
UNRESOLVED = "cannot be resolved"
REFUSED = [
    # loopback
    ("https://127.0.0.1:8766/v1", NOT_PUBLIC), ("https://127.8.9.10/v1", NOT_PUBLIC), ("https://[::1]/v1", NOT_PUBLIC),
    ("https://127.0.0.1./v1", NOT_PUBLIC),
    # private
    ("https://10.1.2.3/v1", NOT_PUBLIC), ("https://172.16.0.1/v1", NOT_PUBLIC), ("https://172.31.255.254", NOT_PUBLIC),
    ("https://192.168.1.20:8443/v1", NOT_PUBLIC),
    # link local
    ("https://169.254.169.254/v1", NOT_PUBLIC), ("https://[fe80::1]/v1", NOT_PUBLIC),
    # carrier-grade NAT, Tailscale, unique local
    ("https://100.64.0.1", NOT_PUBLIC), ("https://100.101.102.103/v1", NOT_PUBLIC), ("https://100.127.255.254", NOT_PUBLIC),
    ("https://[fd7a:115c:a1e0::1]/v1", NOT_PUBLIC), ("https://[fc00::1]", NOT_PUBLIC), ("https://[fdff::1]", NOT_PUBLIC),
    # unspecified, multicast, reserved
    ("https://0.0.0.0:8765/v1", NOT_PUBLIC), ("https://[::]/v1", NOT_PUBLIC), ("https://224.0.0.1", NOT_PUBLIC),
    ("https://255.255.255.255", NOT_PUBLIC), ("https://198.18.0.1", NOT_PUBLIC), ("https://[ff02::1]", NOT_PUBLIC),
    # IPv6 forms that carry an IPv4 address, and documentation space
    ("https://[::ffff:127.0.0.1]/v1", NOT_PUBLIC), ("https://[::ffff:10.0.0.1]", NOT_PUBLIC),
    ("https://[::ffff:8.8.8.8]", NOT_PUBLIC), ("https://[::127.0.0.1]", NOT_PUBLIC),
    ("https://[64:ff9b::a00:1]", NOT_PUBLIC), ("https://[2002:a00:1::1]", NOT_PUBLIC), ("https://[2001:db8::1]", NOT_PUBLIC),
    # the other special-purpose blocks, one case each
    ("https://192.0.0.8", NOT_PUBLIC), ("https://192.0.2.1", NOT_PUBLIC), ("https://192.88.99.1", NOT_PUBLIC),
    ("https://198.51.100.1", NOT_PUBLIC), ("https://203.0.113.1", NOT_PUBLIC), ("https://[2001:1::1]", NOT_PUBLIC),
    ("https://[3fff::1]", NOT_PUBLIC),
    # the real resolver raises UnicodeError, not OSError, for a label over 63 characters
    ("https://" + "a" * 64 + ".example.com/v1", "cannot be resolved"),
    # IP addresses written another way
    ("https://2130706433/v1", NUMERIC), ("https://0x7f000001/v1", NUMERIC), ("https://0x7f.0.0.1", NUMERIC),
    ("https://127.1/v1", NUMERIC), ("https://0177.0.0.1", NUMERIC), ("https://010.0.0.1", NUMERIC),
    ("https://134744072", NUMERIC),
    # names that only mean something nearby
    ("https://localhost:8766/v1", NAME), ("https://LOCALHOST/v1", NAME), ("https://localhost./v1", NAME),
    ("https://api.localhost/v1", NAME), ("https://nas.local/v1", NAME), ("https://svc.internal", NAME),
    ("https://host.docker.internal:8765/v1", NAME), ("https://laptop.tail1234.ts.net/v1", NAME),
    ("https://Laptop.Tail1234.TS.NET./v1", NAME), ("https://nas:8765/v1", NAME), ("https://qdrant", NAME),
    # not https
    ("http://api.openai.com/v1", HTTPS), ("http://8.8.8.8/v1", HTTPS), ("ftp://api.openai.com", HTTPS),
    ("api.openai.com/v1", HTTPS), ("//api.openai.com/v1", HTTPS),
    # anything two URL readers could understand differently
    ("https://user@api.openai.com/v1", PLAIN), ("https://api.openai.com@127.0.0.1/v1", PLAIN),
    ("'https://api.openai.com\\@127.0.0.1/v1'", PLAIN), ("https://127.0.0.1#@api.openai.com", PLAIN),
    ("https://api.openai.com/v1?host=x", PLAIN), ("https://%31%32%37.0.0.1/v1", PLAIN),
    ("https://１２７.0.0.1/v1", PLAIN), ("https://api。openai.com/v1", PLAIN),
    ("https://", PLAIN), ("https:///v1", PLAIN), ("https://api.openai.com:99999/v1", PLAIN),
    ("https://api..openai.com/v1", PLAIN), ("https://api.openai.com../v1", PLAIN),
    ("https://[fe80::1%25eth0]/v1", PLAIN), ("https://[api.openai.com]/v1", PLAIN),
    ("https://${OWNER_HOST}/v1", PLAIN), ("https://api.openai.com/v1 # my laptop", PLAIN),
    (" https://api.openai.com/v1", HTTPS),
    # names whose resolution leads inside
    ("https://private.example.com/v1", RESOLVES), ("https://loop.example.com/v1", RESOLVES),
    ("https://loop6.example.com/v1", RESOLVES), ("https://tail.example.com/v1", RESOLVES),
    ("https://tail6.example.com/v1", RESOLVES), ("https://link.example.com/v1", RESOLVES),
    ("https://mapped.example.com/v1", RESOLVES), ("https://mixed.example.com/v1", RESOLVES),
    ("https://mixed6.example.com/v1", RESOLVES), ("https://garbage.example.com/v1", RESOLVES),
    # resolution that gives nothing
    ("https://empty.example.com/v1", UNRESOLVED), ("https://unknown.example.com/v1", UNRESOLVED),
]
ALLOWED = [
    "", "''", "https://api.openai.com/v1", "'https://api.openai.com/v1'", "HTTPS://API.OPENAI.COM/v1",
    "https://api.openai.com./v1", "https://gateway.example.com:8443/openai/v1/", f"https://{PUBLIC4}/v1",
    "https://8.8.8.8", f"https://[{PUBLIC6}]:443/v1",
]
SETTINGS = ("OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "EMBEDDING_BASE_URL", "SPEAKING_TRANSCRIPTION_BASE_URL",
            "YOUTUBE_API_BASE_URL", "TELEGRAM_API_BASE_URL", "QDRANT_URL")


class Urls(Case):
    def setUp(self):
        super().setUp()
        self.dns_log = os.path.join(self.tmp, "dns.log")
        self.ok("new", "alice")
        with open(self.path("alice", "settings.env"), encoding="utf-8") as fh:
            self.base = fh.read()

    def run_tool(self, *args, root=None, stdin="", env=None):
        cmd = [sys.executable, "-B", "-c", RUNNER, TOOL, "--root", root or self.root] + list(args)
        env = dict(self.env, FAKE_DNS=json.dumps(DNS), FAKE_DNS_LOG=self.dns_log, **(env or {}))
        return subprocess.run(cmd, input=stdin, capture_output=True, text=True, env=env, timeout=60)

    def write(self, *lines):
        with open(self.path("alice", "settings.env"), "w", encoding="utf-8") as fh:
            fh.write(self.base + "".join(line + "\n" for line in lines))

    def asked(self):
        if not os.path.exists(self.dns_log):
            return []
        with open(self.dns_log) as fh:
            return fh.read().split()

    def assert_refused(self, key, p):
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn(f"{key} is refused", p.stderr)
        self.assertIn(f"delete the {key} line", p.stderr)


class Addresses(Urls):
    def test_every_inward_address_is_refused_before_any_docker_call(self):
        for value, reason in REFUSED:
            with self.subTest(value=value):
                self.write(f"OPENAI_BASE_URL={value}")
                p = self.run_tool("up", "alice", "--allow-ai")
                self.assert_refused("OPENAI_BASE_URL", p)
                self.assertIn(reason, p.stderr)
                self.assertEqual(self.calls(), [])
        # an escaped closing quote would let Compose read a setting this tool does not see
        self.write("X='a\\'", "Y='OPENAI_BASE_URL=https://127.0.0.1 #'")
        p = self.run_tool("up", "alice", "--allow-ai")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertEqual(self.calls(), [])

    def test_public_https_addresses_and_unset_values_start(self):
        for value in ALLOWED:
            with self.subTest(value=value):
                self.write(f"OPENAI_BASE_URL={value}")
                self.ok("up", "alice", "--allow-ai")

    def test_nothing_set_resolves_nothing(self):
        self.ok("up", "alice")
        self.assertEqual(self.asked(), [])

    def test_the_name_asked_is_the_one_written_in_lower_case_and_literals_are_not_asked(self):
        self.write("OPENAI_BASE_URL=HTTPS://API.OPENAI.COM/v1", "ANTHROPIC_BASE_URL=https://8.8.8.8")
        self.ok("up", "alice", "--allow-ai")
        self.assertEqual(self.asked(), ["api.openai.com"])

    def test_the_message_never_shows_the_value_or_the_resolved_address(self):
        self.write("OPENAI_BASE_URL=https://private.example.com:8766/secret-path")
        p = self.run_tool("up", "alice", "--allow-ai")
        self.assert_refused("OPENAI_BASE_URL", p)
        for text in ("private.example.com", "10.0.0.5", "8766", "secret-path"):
            self.assertNotIn(text, p.stdout + p.stderr)


class EverySetting(Urls):
    def test_each_service_address_is_checked_even_with_ai_off(self):
        for key in SETTINGS:
            with self.subTest(key=key):
                self.write(f"{key}=https://192.168.1.20/v1")
                self.assert_refused(key, self.run_tool("up", "alice"))
                self.assert_refused(key, self.run_tool("up", "alice", "--allow-ai"))
                self.assertEqual(self.calls(), [])
                self.write(f"{key}=https://gateway.example.com/v1")
                self.ok("up", "alice")
                os.remove(self.log)

    def test_all_refused_settings_are_named_at_once(self):
        self.write("OPENAI_BASE_URL=https://10.0.0.1", "ANTHROPIC_BASE_URL=https://api.openai.com",
                   "TELEGRAM_API_BASE_URL=https://nas")
        p = self.run_tool("up", "alice", "--allow-ai")
        self.assert_refused("OPENAI_BASE_URL", p)
        self.assert_refused("TELEGRAM_API_BASE_URL", p)
        self.assertNotIn("ANTHROPIC_BASE_URL", p.stderr)

    def test_the_list_covers_every_address_compose_passes_to_the_service(self):
        with open(os.path.join(REPO, "compose.yaml")) as fh:
            passed = set(re.findall(r"^\s+([A-Z0-9_]*URL[A-Z0-9_]*|[A-Z0-9_]*(?:ENDPOINT|PROXY)):", fh.read(), re.M))
        self.assertEqual(passed, set(SETTINGS))
        import flh_invite
        self.assertEqual(set(flh_invite.SERVICE_URLS), set(SETTINGS))


class Commands(Urls):
    BAD = "OPENAI_BASE_URL=https://100.101.102.103/v1"

    def test_up_and_upgrade_refuse_with_or_without_the_flag(self):
        self.write(self.BAD)
        self.fake_database("alice")
        for args in (("up", "alice"), ("up", "alice", "--allow-ai"), ("upgrade", "alice"),
                     ("upgrade", "alice", "--allow-ai")):
            with self.subTest(args=args):
                self.assert_refused("OPENAI_BASE_URL", self.run_tool(*args))
        for args in (("up", "all", "--allow-ai"), ("upgrade", "all", "--allow-ai")):
            with self.subTest(args=args):
                p = self.run_tool(*args)
                self.assertEqual(p.returncode, 1, p.stderr)
                self.assertIn("OPENAI_BASE_URL is refused", p.stderr)
        self.assertEqual(self.calls(), [])
        self.assertFalse(os.path.exists(self.path("alice", "data.backups")))

    def test_restore_refuses(self):
        self.write(self.BAD)
        backup = self.path("alice", "data.backups", "flh-20260101T000000Z")
        os.makedirs(backup)
        self.assert_refused("OPENAI_BASE_URL", self.run_tool("restore", "alice", backup, "--allow-ai"))
        self.assertEqual(self.calls(), [])

    def test_the_instance_can_still_be_stopped_read_backed_up_and_removed(self):
        self.write(self.BAD)
        self.fake_database("alice")
        self.ok("stop", "alice")
        self.ok("logs", "alice")
        self.ok("backup", "alice")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.assertEqual([c for c in self.calls() if "up" in c], [])
        self.assertEqual(self.asked(), [])


if __name__ == "__main__":
    unittest.main()
