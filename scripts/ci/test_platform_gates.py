#!/usr/bin/env python3
"""Platform gates in the workflows and the web manifest (R6-REL-012, -013, -014, -019; standard library only).

  python3 -B -m unittest discover -s scripts/ci -p 'test_platform_gates.py'

Structural text checks (no YAML parser is a dependency here), like test_python_suites.Workflow.
"""
import json
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
WF = os.path.join(REPO, ".github", "workflows")


def read(*parts):
    with open(os.path.join(REPO, *parts)) as fh:
        return fh.read()


def workflows():
    return {f: read(".github", "workflows", f) for f in sorted(os.listdir(WF)) if f.endswith((".yml", ".yaml"))}


class NodeVersion(unittest.TestCase):
    """R6-REL-012: one Node version for CI, the workflows and local runs."""

    def test_nvmrc_is_an_exact_22_release(self):
        self.assertRegex(read(".nvmrc"), r"^22\.\d+\.\d+\n$")

    def test_engines_admit_the_nvmrc_version_and_nothing_older_or_newer_major(self):
        pin = tuple(int(x) for x in read(".nvmrc").strip().split("."))
        rng = json.loads(read("web", "package.json"))["engines"]["node"]
        m = re.fullmatch(r">=(\d+)\.(\d+)\.(\d+) <(\d+)", rng)
        self.assertIsNotNone(m, rng)
        low, major_cap = tuple(int(x) for x in m.groups()[:3]), int(m.group(4))
        self.assertLessEqual(low, pin)
        self.assertEqual(major_cap, pin[0] + 1)
        self.assertGreater(low, (22, 12, 0), "22.12.0 fails 10 recorder tests (2026-11-22)")

    def test_lockfile_root_carries_the_same_engines(self):
        lock = json.loads(read("web", "package-lock.json"))
        self.assertEqual(lock["packages"][""].get("engines"), json.loads(read("web", "package.json"))["engines"])

    def test_the_image_builds_the_workbench_with_the_nvmrc_node(self):
        # R6-REL-055: the Dockerfile's web stage uses the same Node release as CI, pinned by digest.
        m = re.search(r"^FROM node:(\d+\.\d+\.\d+)-alpine[\d.]*@sha256:[0-9a-f]{64} AS web$", read("Dockerfile"), re.M)
        self.assertIsNotNone(m, "the web stage must be node:<version>-alpine…@sha256:<digest>")
        self.assertEqual(m.group(1), read(".nvmrc").strip())

    def test_every_setup_node_reads_nvmrc(self):
        seen = 0
        for name, text in workflows().items():
            for block in text.split("uses: actions/setup-node@")[1:]:
                step = block.split("\n      - ")[0]
                with self.subTest(workflow=name):
                    self.assertIn("node-version-file: .nvmrc", step)
                    self.assertNotRegex(step, r"\n\s+node-version:")
                seen += 1
        self.assertGreaterEqual(seen, 3)


class GoVersion(unittest.TestCase):
    """R6-REL-013: Go comes from go.mod everywhere a workflow sets it up."""

    def test_every_setup_go_reads_go_mod(self):
        seen = 0
        for name, text in workflows().items():
            for block in text.split("uses: actions/setup-go@")[1:]:
                step = block.split("\n      - ")[0]
                with self.subTest(workflow=name):
                    self.assertIn("go-version-file: go.mod", step)
                    self.assertNotRegex(step, r"\n\s+go-version:")
                seen += 1
        self.assertGreaterEqual(seen, 3)

    def test_go_mod_names_a_full_release(self):
        self.assertRegex(read("go.mod"), r"(?m)^go \d+\.\d+\.\d+$")


class Concurrency(unittest.TestCase):
    """R6-REL-014: pull requests cancel their older runs; main and manual runs are never cancelled."""

    def test_groups_are_per_pr_or_per_run(self):
        for name, text in workflows().items():
            m = re.search(r"\nconcurrency:\n  group: (.+)\n  cancel-in-progress: (.+)\n", text)
            if not m:
                continue    # no group: nothing is cancelled
            with self.subTest(workflow=name):
                group, cancel = m.groups()
                self.assertIn("github.run_id", group, "a push to main must not share a group with another push")
                self.assertIn("github.event.pull_request.number", group)
                self.assertNotIn("github.ref", group)
                self.assertEqual(cancel, "${{ github.event_name == 'pull_request' }}")

    def test_no_workflow_cancels_unconditionally(self):
        for name, text in workflows().items():
            with self.subTest(workflow=name):
                self.assertNotRegex(text, r"cancel-in-progress:\s*true")


class Bytecode(unittest.TestCase):
    """R6-REL-019: the ci job fails when any *.pyc or __pycache__ path is tracked."""

    def test_ci_job_lists_tracked_bytecode_and_fails(self):
        job = read(".github", "workflows", "ci.yml").split("\n  ci:\n", 1)[1].split("\n  qdrant-integration:\n", 1)[0]
        step = job.split("- name: No tracked Python bytecode", 1)[1].split("\n      - name:", 1)[0]
        self.assertIn("git ls-files -- '*.pyc' '*.pyo' '*__pycache__*'", step)
        self.assertIn("exit 1", step)

    def test_gitignore_keeps_ignoring_bytecode(self):
        self.assertRegex(read(".gitignore"), r"(?m)^__pycache__/?$")


if __name__ == "__main__":
    unittest.main()
