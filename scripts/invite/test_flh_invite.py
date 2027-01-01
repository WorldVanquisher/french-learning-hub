#!/usr/bin/env python3
"""Tests of scripts/invite/flh_invite.py (standard library only).

Every test runs the tool as a command with HOME in a temporary directory and a FAKE `docker` first on
PATH (it records its arguments and answers just enough for flh-daily.sh's isolated mode). DOCKER_HOST
points at a socket that does not exist, so even a PATH mistake cannot reach a real daemon.
"""
import json
import os
import pwd
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.realpath(os.path.join(HERE, "..", ".."))
TOOL = os.path.join(HERE, "flh_invite.py")
sys.path.insert(0, HERE)

# The fake emulates `docker compose config` from the settings file and the override; it does not prove
# what real Compose resolves. Everything else only records the call.
FAKE_DOCKER = r'''#!/usr/bin/env python3
import json, os, re, sys
argv = sys.argv[1:]
with open(os.environ["FAKE_DOCKER_LOG"], "a") as fh:
    fh.write(json.dumps(argv) + "\n")
if os.environ.get("FAKE_DOCKER_ENV_LOG"):  # which speaking settings the call inherited (names only)
    with open(os.environ["FAKE_DOCKER_ENV_LOG"], "a") as fh:
        fh.write(json.dumps([argv[0], sorted(k for k in os.environ if k.startswith("SPEAKING_"))]) + "\n")
def opt(name):
    return [argv[i + 1] for i, a in enumerate(argv[:-1]) if a == name]
env = {}
for path in opt("--env-file"):
    for line in open(path):
        line = line.strip()
        if line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k] = v.strip("'")
fail = os.environ.get("FAKE_DOCKER_FAIL", "")
if fail and fail in " ".join(argv):
    sys.exit(1)
if "config" in argv and "--environment" in argv:
    print("\n".join(f"{k}={v}" for k, v in env.items()))
elif "config" in argv:
    override = open(opt("-f")[1]).read()
    image = re.search(r"image: *(\S+)", override).group(1)
    volumes = [{"target": "/data", "source": env.get("FLH_DATA_DIR", "")}]
    if env.get("FLH_AUTH_SECRETS_DIR"):
        volumes.append({"target": "/run/flh-auth", "source": env["FLH_AUTH_SECRETS_DIR"]})
    print(json.dumps({"name": opt("-p")[0], "services": {"app": {
        "image": image, "environment": env, "volumes": volumes,
        "user": env.get("FLH_UID", "1000") + ":" + env.get("FLH_GID", "1000"),
        "ports": [{"published": env.get("FLH_HOST_PORT", "8080")}]}}}))
elif "ps" in argv:
    if "--status" not in argv:
        print("fakecontainer")
elif argv[:1] == ["inspect"]:
    print("healthy")
'''


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="flh-invite-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = os.path.join(self.tmp, "home")
        self.root = os.path.join(self.tmp, "instances")
        fake = os.path.join(self.tmp, "fakebin")
        os.makedirs(self.home)
        os.makedirs(fake)
        with open(os.path.join(fake, "docker"), "w") as fh:
            fh.write(FAKE_DOCKER)
        os.chmod(os.path.join(fake, "docker"), 0o755)
        self.log = os.path.join(self.tmp, "docker.log")
        self.env = {"PATH": fake + ":/usr/bin:/bin", "HOME": self.home, "FAKE_DOCKER_LOG": self.log,
                    "DOCKER_HOST": "unix://" + os.path.join(self.tmp, "no-daemon.sock"), "PYTHONDONTWRITEBYTECODE": "1"}

    def run_tool(self, *args, root=None, stdin="", env=None):
        cmd = [sys.executable, "-B", TOOL, "--root", root or self.root] + list(args)
        return subprocess.run(cmd, input=stdin, capture_output=True, text=True, env=dict(self.env, **(env or {})), timeout=60)

    def ok(self, *args, **kw):
        p = self.run_tool(*args, **kw)
        self.assertEqual(p.returncode, 0, f"{args}: {p.stdout}\n{p.stderr}")
        return p

    def refused(self, *args, contains="", **kw):
        p = self.run_tool(*args, **kw)
        self.assertEqual(p.returncode, 2, f"{args}: {p.stdout}\n{p.stderr}")
        self.assertIn(contains, p.stderr)
        return p

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as fh:
            return [json.loads(line) for line in fh]

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def settings(self, name):
        out = {}
        with open(self.path(name, "settings.env")) as fh:
            for line in fh:
                if line.strip() and not line.startswith("#"):
                    k, v = line.rstrip("\n").split("=", 1)
                    out[k] = v
        return out

    def edit_settings(self, name, old, new):
        p = self.path(name, "settings.env")
        with open(p) as fh:
            text = fh.read()
        self.assertIn(old, text)
        with open(p, "w") as fh:
            fh.write(text.replace(old, new, 1))

    def fake_database(self, name, pending=False):
        """A tiny SQLite file whose migration ledger is up to date (or, with pending, empty)."""
        sql = "CREATE TABLE schema_migrations(name TEXT);"
        if not pending:
            sql += "".join(f"INSERT INTO schema_migrations VALUES('{n}');"
                           for n in os.listdir(os.path.join(REPO, "migrations")) if n.endswith(".sql"))
        subprocess.run(["sqlite3", self.path(name, "data", "app.db"), sql], check=True)


class New(Case):
    def test_private_modes_and_layout(self):
        old = os.umask(0)
        self.addCleanup(os.umask, old)
        self.ok("new", "alice")
        for rel, mode in (("", 0o700), ("alice", 0o700), ("alice/data", 0o700), ("alice/auth", 0o700),
                          ("alice/settings.env", 0o600), ("alice/auth/password", 0o600),
                          ("alice/override.yaml", 0o600), ("alice/instance.json", 0o600)):
            self.assertEqual(stat.S_IMODE(os.stat(self.path(*rel.split("/"))).st_mode), mode, rel or "root")

    def test_settings_have_sign_in_on_ai_off_and_no_key(self):
        self.ok("new", "alice", env={"OPENAI_API_KEY": "sk-from-shell", "ANTHROPIC_API_KEY": "sk-ant-from-shell"})
        s = self.settings("alice")
        for key in ("EXTRACTOR_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER",
                    "WRITING_PROVIDER", "SPEAKING_PROVIDER", "SPEAKING_TRANSCRIPTION_PROVIDER", "EMBEDDING_PROVIDER",
                    "SEMANTIC_SEARCH", "LISTENING_PLAYLIST_SOURCE", "LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY"):
            self.assertEqual(s[key], "disabled", key)
        self.assertEqual(s["AI_PROVIDER"], "rule-based")
        self.assertEqual([k for k in s if any(w in k for w in ("KEY", "TOKEN", "MODEL", "BASE_URL", "WORKSPACE"))], [])
        self.assertEqual(s["FLH_AUTH_MODE"], "session")
        self.assertEqual(s["FLH_AUTH_COOKIE_SECURE"], "always")
        self.assertEqual(s["HTTP_ALLOWED_HOSTS"], "flh-alice.vanquisher.world")
        self.assertEqual(s["HTTP_TRUSTED_ORIGINS"], "https://flh-alice.vanquisher.world")
        self.assertEqual(s["FLH_DATA_DIR"], self.path("alice", "data"))
        self.assertEqual(s["FLH_AUTH_SECRETS_DIR"], self.path("alice", "auth"))
        with open(self.path("alice", "settings.env")) as fh:
            self.assertNotIn("sk-", fh.read())
        with open(self.path("alice", "override.yaml")) as fh:
            self.assertIn("image: flh-invite-alice:local", fh.read())

    def test_password_is_random_and_never_printed_or_copied(self):
        out = ""
        for n in ("alice", "bruno"):
            p = self.ok("new", n)
            out += p.stdout + p.stderr
        passwords = []
        for n in ("alice", "bruno"):
            with open(self.path(n, "auth", "password")) as fh:
                passwords.append(fh.read().strip())
        self.assertNotEqual(*passwords)
        for pw in passwords:
            self.assertGreaterEqual(len(pw), 24)
            self.assertNotIn(pw, out)
            for dirpath, _, files in os.walk(self.root):
                for f in files:
                    if f != "password":
                        with open(os.path.join(dirpath, f), errors="replace") as fh:
                            self.assertNotIn(pw, fh.read(), f)

    def test_new_calls_no_docker(self):
        self.ok("new", "alice")
        self.ok("list")
        self.assertEqual(self.calls(), [])

    def test_ports_are_unique_skip_busy_ones_and_are_not_reused(self):
        busy = socket.socket()
        self.addCleanup(busy.close)
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        first = busy.getsockname()[1]
        rng = ["--port-range", f"{first}-{min(first + 40, 65535)}"]
        for n in ("alice", "bruno"):
            self.ok("new", n, *rng)
        ports = [int(self.settings(n)["FLH_HOST_PORT"]) for n in ("alice", "bruno")]
        self.assertNotIn(first, ports)
        self.assertEqual(len(set(ports)), 2)
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.ok("purge", "alice", stdin="alice\ndelete\n")
        self.ok("new", "chloe", *rng)
        self.assertNotIn(int(self.settings("chloe")["FLH_HOST_PORT"]), ports)

    def test_port_range_may_not_include_the_daily_port(self):
        self.refused("new", "alice", "--port-range", "8000-8100", contains="8080")
        self.assertFalse(os.path.exists(self.path("alice")))

    def test_port_range_exhausted(self):
        self.ok("new", "alice", "--port-range", "18291-18291")
        self.refused("new", "bruno", "--port-range", "18291-18291", contains="no free port")

    def test_names(self):
        for bad in ("", "a", "Alice", "al ice", "a_b", "../x", "a/b", "-ab", "ab-", "a--b", "1ab", "x" * 25,
                    "all", "daily", "demo", "app", "removed", "french-learning-hub", "alice\n"):
            self.refused("new", bad, contains="")
        self.assertFalse(os.path.exists(self.root) and [n for n in os.listdir(self.root) if not n.startswith(".")])
        for good in ("al", "alice-2", "x" * 24):
            self.ok("new", good)

    def test_host_is_validated(self):
        for bad in ("https://x.example", "a b.example", "x.example:443", "*.example", "x.example\nFOO=1", "localhost"):
            self.refused("new", "alice", "--host", bad, contains="host")
        self.ok("new", "alice", "--host", "a.example.org")
        self.refused("new", "bruno", "--host", "a.example.org", contains="already")

    def test_trusted_proxies_are_validated(self):
        self.refused("new", "alice", "--trusted-proxies", "10.0.0.1\nAI_PROVIDER=openai", contains="proxies")
        self.refused("new", "alice", "--trusted-proxies", "0.0.0.0/0", contains="proxies")
        self.ok("new", "alice", "--trusted-proxies", "172.20.0.1/32")
        self.assertEqual(self.settings("alice")["FLH_AUTH_TRUSTED_PROXIES"], "172.20.0.1/32")

    def test_never_overwrites(self):
        self.ok("new", "alice")
        with open(self.path("alice", "auth", "password")) as fh:
            before = fh.read()
        self.refused("new", "alice", contains="exists")
        with open(self.path("alice", "auth", "password")) as fh:
            self.assertEqual(fh.read(), before)
        os.makedirs(self.path("bruno"))
        self.refused("new", "bruno", contains="exists")
        self.assertEqual(os.listdir(self.path("bruno")), [])

    def test_removed_name_is_not_reused_while_its_data_is_kept(self):
        self.ok("new", "alice")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.refused("new", "alice", contains="purge")

    def test_existing_directory_that_is_not_a_root_is_refused(self):
        os.makedirs(self.root, mode=0o700)
        with open(self.path("something"), "w"):
            pass
        self.refused("new", "alice", contains="not an instance root")

    def test_root_inside_repository_or_relative_is_refused(self):
        self.refused("new", "alice", root=os.path.join(REPO, "scripts", "invite", "x"), contains="repository")
        self.refused("new", "alice", root="relative/dir", contains="absolute")
        self.assertFalse(os.path.exists(os.path.join(REPO, "scripts", "invite", "x")))


class Daily(Case):
    """The daily instance's directories, settings and project name are always refused."""

    def test_daily_locations_are_refused_and_untouched(self):
        daily = os.path.join(self.home, "flh-daily-data")
        conf = os.path.join(self.home, ".config", "flh")
        os.makedirs(daily)
        os.makedirs(conf)
        link = os.path.join(self.tmp, "link-to-daily")
        os.symlink(daily, link)
        for root in (daily, os.path.join(daily, "sub"), conf, os.path.join(conf, "instances"), self.home,
                     os.path.join(self.home, ".config"), daily + ".backups", link, os.path.join(link, "x"),
                     os.path.join(self.tmp, "elsewhere", "flh-daily-data"), "/"):
            self.refused("new", "alice", root=root, contains="daily")
            self.refused("list", root=root, contains="daily")
        self.assertEqual(os.listdir(daily), [])
        self.assertEqual(os.listdir(conf), [])
        self.assertEqual(self.calls(), [])

    def test_daily_settings_variable_is_protected(self):
        custom = os.path.join(self.tmp, "custom")
        self.refused("new", "alice", root=custom, env={"FLH_DAILY_ENV": os.path.join(custom, "daily.env")}, contains="daily")

    def test_account_home_is_protected_even_when_HOME_differs(self):
        import flh_invite
        real = pwd.getpwuid(os.getuid()).pw_dir
        for p in (real + "/flh-daily-data", real + "/.config/flh", real + "/.config/flh/x", real):
            with self.assertRaises(flh_invite.Refused):
                flh_invite.check_not_daily(p, {"HOME": self.home})

    def test_edited_settings_pointing_at_daily_are_refused_before_any_docker_call(self):
        daily = os.path.join(self.home, "flh-daily-data")
        os.makedirs(daily)
        self.ok("new", "alice")
        data = self.path("alice", "data")
        good = "FLH_DATA_DIR=" + data
        for bad in ("FLH_DATA_DIR=" + daily, "FLH_DATA_DIR='" + daily + "'", good + "\nFLH_DATA_DIR=" + daily,
                    good + "\nexport FLH_DATA_DIR=" + daily, good + "\n FLH_DATA_DIR: " + daily,
                    good + "\nCOMPOSE_PROJECT_NAME=french-learning-hub"):
            self.edit_settings("alice", good, bad)
            for cmd in ("up", "backup", "upgrade", "stop", "check"):
                self.refused(cmd, "alice")
            self.edit_settings("alice", bad, good)
        self.assertEqual(self.calls(), [])
        self.ok("up", "alice")

    def test_symlinked_data_or_instance_is_refused(self):
        daily = os.path.join(self.home, "flh-daily-data")
        os.makedirs(daily)
        self.ok("new", "alice")
        os.rmdir(self.path("alice", "data"))
        os.symlink(daily, self.path("alice", "data"))
        self.refused("up", "alice", contains="symbolic link")
        os.symlink(daily, self.path("bruno"))
        self.refused("up", "bruno", contains="symbolic link")
        os.remove(self.path("alice", "data"))
        os.mkdir(self.path("alice", "data"), 0o700)
        os.symlink(daily, self.path("alice", "data.backups"))
        self.refused("backup", "alice", contains="symbolic link")
        self.assertEqual(self.calls(), [])

    def test_symlinked_removed_directory_is_refused(self):
        daily = os.path.join(self.home, "flh-daily-data")
        os.makedirs(daily)
        self.ok("new", "alice")
        os.symlink(daily, self.path("removed"))
        self.refused("remove", "alice", stdin="alice\nremove\n", contains="symbolic link")
        os.makedirs(os.path.join(daily, "bruno-20260101T000000Z"))
        self.refused("recover", "bruno", contains="symbolic link")
        self.assertEqual(os.listdir(daily), ["bruno-20260101T000000Z"])
        self.assertTrue(os.path.isdir(self.path("alice")))
        self.assertEqual(self.calls(), [])

    def test_edited_project_or_override_is_refused(self):
        self.ok("new", "alice")
        meta = self.path("alice", "instance.json")
        with open(meta) as fh:
            good = fh.read()
        with open(meta, "w") as fh:
            fh.write(good.replace("flh-invite-alice", "french-learning-hub"))
        self.refused("up", "alice", contains="instance.json")
        with open(meta, "w") as fh:
            fh.write(good)
        with open(self.path("alice", "override.yaml"), "a") as fh:
            fh.write("    volumes: ['/somewhere:/data']\n")
        self.refused("up", "alice", contains="override")
        self.assertEqual(self.calls(), [])


class Operate(Case):
    def compose_calls(self):
        return [c for c in self.calls() if c[:1] == ["compose"]]

    def verbs(self, name=None):
        out = []
        for c in self.compose_calls():
            project = c[c.index("-p") + 1]
            verb = c[c.index("--env-file") + 2]
            if verb not in ("config", "ps"):
                out.append((project.replace("flh-invite-", ""), verb))
        return [v for n, v in out if n == name] if name else out

    def test_every_docker_call_is_isolated(self):
        self.ok("new", "alice")
        self.ok("new", "bruno")
        self.ok("up", "all")
        self.ok("stop", "alice")
        self.ok("logs", "bruno")
        self.assertTrue(self.compose_calls())
        for c in self.compose_calls():
            project = c[c.index("-p") + 1]
            self.assertIn(project, ("flh-invite-alice", "flh-invite-bruno"))
            name = project.replace("flh-invite-", "")
            self.assertEqual(c[c.index("--env-file") + 1], self.path(name, "settings.env"))
            self.assertIn(self.path(name, "override.yaml"), c)
            if c[c.index("--env-file") + 2] != "config":  # the first call decides whether to layer it
                self.assertIn(os.path.join(REPO, "compose.auth.yaml"), c)
        # flh-daily.sh up builds the image before anything else (UWA-001)
        self.assertEqual(self.verbs(), [("alice", "build"), ("alice", "up"), ("bruno", "build"), ("bruno", "up"),
                                        ("alice", "stop"), ("bruno", "logs")])

    def test_inherited_selectors_do_not_leak(self):
        self.ok("new", "alice")
        self.ok("up", "alice", env={"FLH_COMPOSE_PROJECT": "french-learning-hub", "FLH_COMPOSE_OVERRIDE": "/nonexistent",
                                    "FLH_DAILY_ENV": "/nonexistent", "COMPOSE_FILE": "/nonexistent"})
        self.assertEqual(self.verbs(), [("alice", "build"), ("alice", "up")])

    def test_check_runs_the_real_script_validation(self):
        self.ok("new", "alice")
        p = self.ok("check", "alice")
        self.assertIn("flh-invite-alice", p.stdout)
        self.assertIn("sign-in:    session", p.stdout)
        self.assertIn("analysis:   rule-based", p.stdout)

    def test_ai_needs_an_explicit_flag(self):
        self.ok("new", "alice")
        self.edit_settings("alice", "READING_PROVIDER=disabled", "READING_PROVIDER=openai\nOPENAI_API_KEY='k-secret-value'\nOPENAI_MODEL=m")
        p = self.refused("up", "alice", contains="--allow-ai")
        self.assertNotIn("k-secret-value", p.stdout + p.stderr)
        self.assertEqual(self.calls(), [])
        p = self.run_tool("up", "alice", "--allow-ai")
        self.assertNotIn("k-secret-value", p.stdout + p.stderr)
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_sign_in_and_public_host_are_required(self):
        self.ok("new", "alice")
        for old, new in (("FLH_AUTH_MODE=session", "FLH_AUTH_MODE=off"),
                         ("FLH_AUTH_COOKIE_SECURE=always", "FLH_AUTH_COOKIE_SECURE=auto"),
                         ("FLH_HOST_PORT=", "FLH_HOST_PORT=8080\n#")):
            self.edit_settings("alice", old, new)
            self.refused("up", "alice")
            self.edit_settings("alice", new, old)
        self.assertEqual(self.calls(), [])

    def test_backup_one_and_all_continues_past_a_failure(self):
        for n in ("alice", "bruno", "chloe"):
            self.ok("new", n)
        for n in ("alice", "bruno", "chloe"):
            self.fake_database(n)
        p = self.run_tool("backup", "all", env={"FAKE_DOCKER_FAIL": "flh-invite-bruno"})
        self.assertEqual(p.returncode, 1, p.stderr)
        self.assertIn("bruno", p.stderr)
        for n in ("alice", "chloe"):
            self.assertEqual(len(os.listdir(self.path(n, "data.backups"))), 1, n)
        time.sleep(1.1)  # flh-daily.sh names backups to the second and refuses to overwrite one
        self.ok("backup", "alice")

    def test_upgrade_backs_up_first_and_stops_at_the_first_failure(self):
        for n in ("alice", "bruno"):
            self.ok("new", n)
            self.fake_database(n)
        self.ok("upgrade", "alice")
        verbs = self.verbs("alice")
        self.assertLess(verbs.index("stop"), verbs.index("up"))
        self.assertEqual(len(os.listdir(self.path("alice", "data.backups"))), 1)
        os.remove(self.log)
        p = self.run_tool("upgrade", "all", env={"FAKE_DOCKER_FAIL": "flh-invite-alice -f"})
        self.assertEqual(p.returncode, 1)
        self.assertEqual(self.verbs("bruno"), [])
        self.assertIn("not attempted: bruno", p.stderr)

    def test_upgrade_with_pending_migrations_takes_both_backups(self):
        self.ok("new", "alice")
        self.fake_database("alice", pending=True)
        self.ok("upgrade", "alice")
        self.assertEqual(len(os.listdir(self.path("alice", "data.backups"))), 2)
        self.assertIn("up", self.verbs("alice"))

    def test_recover_puts_a_removed_instance_back(self):
        self.ok("new", "alice")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.ok("recover", "alice")
        self.ok("up", "alice")
        self.refused("recover", "alice", contains="exists")

    def test_upgrade_does_not_start_a_new_version_when_the_backup_fails(self):
        self.ok("new", "alice")
        with open(self.path("alice", "data", "app.db"), "w") as fh:
            fh.write("not a database")
        p = self.run_tool("upgrade", "alice")
        self.assertEqual(p.returncode, 1)
        self.assertNotIn("up", self.verbs("alice"))

    def test_upgrade_without_a_database_just_starts(self):
        self.ok("new", "alice")
        self.ok("upgrade", "alice")
        self.assertEqual(self.verbs("alice"), ["build", "up"])

    def test_unknown_instance_and_all_on_empty_root(self):
        self.ok("new", "alice")
        self.refused("up", "nobody", contains="no instance")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        os.remove(self.log)
        self.refused("up", "all", contains="no instance")
        self.assertEqual(self.calls(), [])

    def test_restore_only_takes_this_instances_own_backup(self):
        for n in ("alice", "bruno"):
            self.ok("new", n)
            self.fake_database(n)
            self.ok("backup", n)
        theirs = self.path("bruno", "data.backups", os.listdir(self.path("bruno", "data.backups"))[0])
        os.remove(self.log)
        self.refused("restore", "alice", theirs, contains="own backups")
        self.assertEqual(self.calls(), [])
        mine = self.path("alice", "data.backups", os.listdir(self.path("alice", "data.backups"))[0])
        self.ok("restore", "alice", mine)
        self.assertEqual(self.verbs("alice"), ["stop", "up"])


class Remove(Case):
    def setUp(self):
        super().setUp()
        self.ok("new", "alice")
        self.fake_database("alice")
        self.ok("backup", "alice")
        os.remove(self.log)

    def test_needs_both_confirmations(self):
        for stdin in ("", "alice\n", "alice\nyes\n", "bruno\nremove\n"):
            self.refused("remove", "alice", stdin=stdin, contains="nothing was changed")
        self.assertTrue(os.path.isfile(self.path("alice", "data", "app.db")))
        self.assertEqual(self.calls(), [])

    def test_stops_keeps_data_and_lists_backups(self):
        p = self.ok("remove", "alice", stdin="alice\nremove\n")
        self.assertFalse(os.path.exists(self.path("alice")))
        kept = os.listdir(self.path("removed"))
        self.assertEqual(len(kept), 1)
        base = self.path("removed", kept[0])
        self.assertTrue(os.path.isfile(os.path.join(base, "data", "app.db")))
        backup = os.listdir(os.path.join(base, "data.backups"))[0]
        self.assertIn(os.path.join(base, "data.backups", backup), p.stdout)
        self.assertIn("docker compose -p flh-invite-alice down", p.stdout)
        verbs = [c[c.index("--env-file") + 2] for c in self.calls() if "--env-file" in c]
        self.assertIn("stop", verbs)
        self.assertNotIn("down", verbs)

    def test_a_failed_stop_changes_nothing(self):
        p = self.run_tool("remove", "alice", stdin="alice\nremove\n", env={"FAKE_DOCKER_FAIL": "stop"})
        self.assertEqual(p.returncode, 1)
        self.assertTrue(os.path.isfile(self.path("alice", "data", "app.db")))

    def test_purge_deletes_every_copy_under_the_root_only_after_both_confirmations(self):
        self.refused("purge", "alice", stdin="alice\ndelete\n", contains="remove it first")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.refused("purge", "alice", stdin="alice\n", contains="nothing was changed")
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(outside)
        with open(os.path.join(outside, "keep"), "w"):
            pass
        kept = self.path("removed", os.listdir(self.path("removed"))[0])
        os.symlink(outside, os.path.join(kept, "data.before-restore-x"))
        p = self.ok("purge", "alice", stdin="alice\ndelete\n")
        self.assertEqual(os.listdir(self.path("removed")), [])
        self.assertTrue(os.path.exists(os.path.join(outside, "keep")))
        self.assertIn("copies outside", p.stdout)

    def test_purge_matches_the_exact_name(self):
        self.ok("new", "alice-2")
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.ok("remove", "alice-2", stdin="alice-2\nremove\n")
        self.ok("purge", "alice", stdin="alice\ndelete\n")
        self.assertEqual([n.startswith("alice-2-") for n in os.listdir(self.path("removed"))], [True])


class List(Case):
    def test_lists_without_secrets_or_docker(self):
        self.ok("new", "alice")
        self.fake_database("alice")
        p = self.ok("list")
        self.assertIn("alice", p.stdout)
        self.assertIn("flh-alice.vanquisher.world", p.stdout)
        self.assertIn(self.settings("alice")["FLH_HOST_PORT"], p.stdout)
        with open(self.path("alice", "auth", "password")) as fh:
            self.assertNotIn(fh.read().strip(), p.stdout + p.stderr)
        self.assertEqual(self.calls(), [])

    def test_empty(self):
        self.assertIn("no instances", self.ok("list").stdout)
        self.assertFalse(os.path.exists(self.root))


if __name__ == "__main__":
    unittest.main()
