"""Every setting the server reads is forwarded by compose.yaml, fixed by it, or excluded on purpose (R3-064).

  python3 -I -B scripts/release/test_compose_forwarding.py

The server's settings are the names internal/config and cmd/server read; the forwarded ones are
the keys under the app service's `environment:` in compose.yaml. A server setting that is neither
forwarded nor listed in EXCLUDED fails, and so does an excluded name that compose now forwards:
both directions need a deliberate edit here, with the reason.
"""
import glob
import os
import re
import unittest

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))

# set by compose.yaml to a fixed value, never taken from the operator's settings
FIXED = {"PORT", "DB_PATH"}

# name -> why the packaged release does not forward it
EXCLUDED = {
    "LISTEN_HOST": "the container listens on every interface inside its network; compose publishes 127.0.0.1 only",
    # FLH_AUTH_* are forwarded since R6-REL-053 (sign-in adopted as an opt-in mode, R6-REL-052).
}

# Settings another lane's pending change adds, which compose must NOT forward either. They may be
# absent from this tree (the other lane is not merged yet); once read, they count as excluded.
EXCLUDED_WHEN_PRESENT = {
    # R6-WB-003 migration gate (workbooks lane): the daily path is the backup marker written by
    # flh-daily.sh up; FLH_MIGRATE=apply stays an explicit, manual escape hatch (workbooks NOTES, R6-REL-059).
    "FLH_MIGRATE": "manual escape hatch for the migration gate; the daily wrapper writes the backup marker instead",
}


def server_settings():
    names = set()
    for f in (glob.glob(os.path.join(REPO, "internal", "config", "*.go")) + glob.glob(os.path.join(REPO, "cmd", "server", "*.go"))
              + glob.glob(os.path.join(REPO, "internal", "transport", "http", "auth*.go"))
              + glob.glob(os.path.join(REPO, "internal", "storage", "sqlite", "migrate*.go"))):
        if f.endswith("_test.go"):
            continue
        with open(f, encoding="utf-8") as fh:
            text = fh.read()
        names |= set(re.findall(r'(?:Getenv|LookupEnv|getdur|getint|getbool|get\w*|\.get)\(\s*"([A-Z][A-Z0-9_]+)"', text))
        names |= set(re.findall(r'^\s*(?:const\s+)?\w*Env\s*=\s*"([A-Z][A-Z0-9_]+)"', text, re.M))
    return names


def forwarded():
    with open(os.path.join(REPO, "compose.yaml"), encoding="utf-8") as fh:
        text = fh.read()
    m = re.search(r"^  app:\n(.*?)(?=^  [a-z][a-z0-9_-]*:\n|\Z)", text, re.S | re.M)
    assert m, "compose.yaml has no app service"
    env = re.search(r"^    environment:\n((?:^      .*\n)+)", m.group(1), re.M)
    assert env, "the app service has no environment block"
    return dict(re.findall(r"^      ([A-Z][A-Z0-9_]+):\s*(.*)$", env.group(1), re.M))


class ComposeForwarding(unittest.TestCase):
    def test_every_server_setting_is_forwarded_or_excluded_on_purpose(self):
        read, fwd = server_settings(), set(forwarded())
        self.assertGreater(len(read), 30, "the settings scan found too few names; the reader pattern changed")
        self.assertEqual(sorted(read - fwd - set(EXCLUDED_WHEN_PRESENT)), sorted(EXCLUDED), "server settings compose does not forward")

    def test_excluded_names_are_not_forwarded_and_fixed_ones_are_literal(self):
        env = forwarded()
        self.assertEqual(sorted((set(EXCLUDED) | set(EXCLUDED_WHEN_PRESENT)) & set(env)), [])
        for name in FIXED:
            with self.subTest(name=name):
                self.assertIn(name, env)
                self.assertNotIn("${", env[name], f"{name} must be fixed, not taken from the settings")

    def test_sign_in_is_forwarded_off_by_default_and_mounted_only_by_the_auth_file(self):
        env = forwarded()
        auth = sorted(k for k in env if k.startswith("FLH_AUTH_"))
        self.assertEqual(auth, sorted(n for n in server_settings() if n.startswith("FLH_AUTH_")))
        self.assertEqual(env["FLH_AUTH_MODE"], "${FLH_AUTH_MODE:-off}")
        for k in auth:
            if k != "FLH_AUTH_MODE":
                self.assertEqual(env[k], "${%s:-}" % k, f"{k} must default to unset")
        with open(os.path.join(REPO, "compose.yaml"), encoding="utf-8") as fh:
            self.assertNotIn("target: /run/flh-auth", fh.read(), "compose.yaml itself must not mount the secrets")
        with open(os.path.join(REPO, "compose.auth.yaml"), encoding="utf-8") as fh:
            layer = fh.read()
        for needle in ("target: /run/flh-auth", "read_only: true", "create_host_path: false", "${FLH_AUTH_SECRETS_DIR:?"):
            self.assertIn(needle, layer)

    def test_extractor_contract_defaults_to_the_servers_choice(self):
        # R6-REL-062: extraction's EXTRACTOR_CONTRACT (R6-EXT-056) is forwarded empty, so the server default holds.
        self.assertEqual(forwarded().get("EXTRACTOR_CONTRACT"), "${EXTRACTOR_CONTRACT:-}")

    def test_local_transcription_exclusion_matches_the_wrapper(self):
        with open(os.path.join(REPO, "scripts", "daily", "flh-daily.sh"), encoding="utf-8") as fh:
            wrapper = fh.read()
        refuses_local = 'if stt not in ("openai", "disabled")' in wrapper
        self.assertEqual(refuses_local, "SPEAKING_TRANSCRIPTION_BASE_URL" in EXCLUDED,
                         "the wrapper and compose must enable local transcription together")


if __name__ == "__main__":
    unittest.main()
