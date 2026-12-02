#!/usr/bin/env python3
"""Where an invited person's recording can be sent. Standard library only.

A local transcription service (tools/speaking) is the operator's own machine and is for the operator's
instance only: a new invite instance has transcription off, nothing in the operator's shell turns it on,
and `up`, `upgrade` and `restore` refuse the local provider even with --allow-ai.
"""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from test_flh_invite import REPO, Case  # noqa: E402

OFF = "SPEAKING_TRANSCRIPTION_PROVIDER=disabled"
LOCAL = ("SPEAKING_TRANSCRIPTION_MODEL=owner-deployment\n"
         "SPEAKING_TRANSCRIPTION_BASE_URL=http://owner-laptop.invalid:8766/v1")
SHELL = {"SPEAKING_TRANSCRIPTION_PROVIDER": "local", "SPEAKING_TRANSCRIPTION_MODEL": "owner-deployment",
         "SPEAKING_TRANSCRIPTION_BASE_URL": "http://owner-laptop.invalid:8766/v1"}


class Defaults(Case):
    def test_a_new_instance_names_no_transcription_service_whatever_the_shell_says(self):
        self.ok("new", "alice", env=SHELL)
        s = self.settings("alice")
        self.assertEqual({k: v for k, v in s.items() if k.startswith("SPEAKING_")},
                         {"SPEAKING_PROVIDER": "disabled", "SPEAKING_TRANSCRIPTION_PROVIDER": "disabled"})
        with open(self.path("alice", "override.yaml")) as fh:
            self.assertNotIn("SPEAKING", fh.read())

    def test_the_operators_shell_never_reaches_compose(self):
        self.ok("new", "alice")
        seen = os.path.join(self.tmp, "docker.env")
        self.ok("up", "alice", env=dict(SHELL, FAKE_DOCKER_ENV_LOG=seen))
        with open(seen) as fh:
            inherited = [json.loads(line) for line in fh]
        # Compose resolves settings; `docker inspect` (the health wait) resolves nothing.
        self.assertIn("compose", [command for command, _ in inherited])
        self.assertEqual([names for command, names in inherited if command == "compose" and names], [])
        self.assertEqual({command for command, names in inherited if names} - {"inspect"}, set())

    def test_compose_itself_defaults_to_no_transcription_service(self):
        with open(os.path.join(REPO, "compose.yaml")) as fh:
            lines = [line.strip() for line in fh]
        self.assertIn("SPEAKING_TRANSCRIPTION_PROVIDER: ${SPEAKING_TRANSCRIPTION_PROVIDER:-disabled}", lines)
        self.assertIn("SPEAKING_TRANSCRIPTION_BASE_URL: ${SPEAKING_TRANSCRIPTION_BASE_URL:-}", lines)


class LocalService(Case):
    def use(self, provider):
        self.ok("new", "alice")
        self.edit_settings("alice", OFF, f"SPEAKING_TRANSCRIPTION_PROVIDER={provider}\n{LOCAL}")

    def test_up_and_upgrade_refuse_it_with_or_without_allow_ai(self):
        self.use("local")
        for args in (("up", "alice"), ("up", "alice", "--allow-ai"), ("upgrade", "alice", "--allow-ai"),
                     ("up", "all", "--allow-ai")):
            p = self.run_tool(*args)
            self.assertNotEqual(p.returncode, 0, args)
            self.assertIn("operator's own", p.stderr, args)
            self.assertNotIn("owner-laptop", p.stdout + p.stderr, args)
        self.assertEqual(self.calls(), [])

    def test_restore_refuses_it(self):
        self.use("local")
        backup = self.path("alice", "data.backups", "flh-20260101T000000Z")
        os.makedirs(backup)
        self.refused("restore", "alice", backup, "--allow-ai", contains="operator's own")
        self.assertEqual(self.calls(), [])

    def test_other_spellings_of_the_value_are_refused_too(self):
        self.ok("new", "alice")
        previous = OFF
        for value in ("'local'", "LOCAL", "local # my laptop", "${STT}"):
            new = f"SPEAKING_TRANSCRIPTION_PROVIDER={value}"
            self.edit_settings("alice", previous, new)
            previous = new
            self.refused("up", "alice", "--allow-ai", contains="SPEAKING_TRANSCRIPTION_PROVIDER")
        self.assertEqual(self.calls(), [])

    def test_a_hosted_provider_with_the_persons_own_key_still_works_with_the_flag(self):
        self.ok("new", "alice")
        self.edit_settings("alice", OFF, "SPEAKING_TRANSCRIPTION_PROVIDER=openai\nSPEAKING_TRANSCRIPTION_MODEL=m\n"
                                         "OPENAI_API_KEY='k-secret-value'")
        self.refused("up", "alice", contains="--allow-ai")
        self.ok("up", "alice", "--allow-ai")


if __name__ == "__main__":
    unittest.main()
