#!/usr/bin/env python3
"""The speaking.yml job (R6-REL-015): pinned wheels, path filter and the result judge (standard library).

  python3 -B -m unittest discover -s scripts/ci -p 'test_speaking_ci.py'
"""
import contextlib
import importlib.util
import io
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
spec = importlib.util.spec_from_file_location("speaking_deps_check", os.path.join(HERE, "speaking_deps_check.py"))
SDC = importlib.util.module_from_spec(spec)
spec.loader.exec_module(SDC)


def read(*parts):
    with open(os.path.join(REPO, *parts)) as fh:
        return fh.read()


def pins(text):
    return {m.group(1): m.group(0) for m in re.finditer(r"(?m)^([a-z0-9_.-]+)==\S+ --hash=sha256:[0-9a-f]{64}", text)}


class Lock(unittest.TestCase):
    def test_numpy_and_av_lines_equal_the_speaking_lock(self):
        ours, theirs = pins(read("scripts", "ci", "speaking-numpy-av.lock")), pins(read("tools", "speaking", "requirements-cpu.lock"))
        self.assertEqual(sorted(ours), ["av", "numpy"])
        for name, line in ours.items():
            self.assertEqual(line, theirs.get(name), f"{name} drifted from tools/speaking/requirements-cpu.lock")


class Workflow(unittest.TestCase):
    TEXT = read(".github", "workflows", "speaking.yml")

    def test_runs_on_speaking_changes_and_installs_only_the_locked_wheels(self):
        on = self.TEXT.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertEqual(on.count('- "tools/speaking/**"'), 2)  # pull_request and push
        self.assertIn("--require-hashes --only-binary=:all: -r scripts/ci/speaking-numpy-av.lock", self.TEXT)
        self.assertNotIn("torch", self.TEXT.split("jobs:", 1)[1].split("No NumPy/PyAV", 1)[0].replace("torch and transformers are not", ""))

    def test_judge_step_runs_after_the_tests_and_fails_the_job(self):
        self.assertIn('scripts/ci/speaking_deps_check.py "$RUNNER_TEMP/speaking.json" --min-ran', self.TEXT)
        self.assertNotIn("continue-on-error", self.TEXT)


class Judge(unittest.TestCase):
    TORCH = "needs torch, transformers and FLH_SPEAKING_TOKENIZER_DIR"

    def test_numpy_av_installed_and_only_training_skipped_passes(self):
        self.assertEqual(SDC.judge({"ran": 138, "failures": 0, "errors": 0, "skips_by_reason": {self.TORCH: 6}}, 138), [])

    def test_a_numpy_or_av_skip_fails(self):
        for reason in ("needs numpy and av", "needs numpy and av (run in the image)"):
            self.assertTrue(SDC.judge({"ran": 138, "skips_by_reason": {reason: 18, self.TORCH: 6}}, 138))

    def test_failures_unknown_skips_and_too_few_tests_fail(self):
        self.assertTrue(SDC.judge({"ran": 138, "failures": 1}, 138))
        self.assertTrue(SDC.judge({"ran": 138, "skips_by_reason": {"needs a GPU": 1}}, 138))
        self.assertTrue(SDC.judge({"ran": 10}, 138))

    def test_unreadable_results_fail(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(SDC.main([os.path.join(HERE, "does-not-exist.json")]), 1)
        self.assertIn("FAIL unreadable results", out.getvalue())


if __name__ == "__main__":
    unittest.main()
