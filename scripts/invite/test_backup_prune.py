#!/usr/bin/env python3
"""INV2-002: `backup --all`, `prune`, and the systemd user unit generator. Standard library only."""
import datetime
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from test_flh_invite import Case  # noqa: E402


def stamp(days_ago, extra_seconds=0):
    t = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days_ago, seconds=extra_seconds)
    return t.strftime("%Y%m%dT%H%M%SZ")


class Prune(Case):
    def backup_dir(self, name, days_ago, suffix=""):
        d = self.path(name, "data.backups", f"flh-{stamp(days_ago)}{suffix}")
        os.makedirs(d, mode=0o700)
        with open(os.path.join(d, "app.db"), "w") as fh:
            fh.write(f"backup of {name}")
        return d

    def instance(self, name, with_db=True):
        self.ok("new", name)
        if with_db:
            self.fake_database(name)

    def removed_copy(self, name, days_ago):
        self.ok("remove", name, stdin=f"{name}\nremove\n")
        src = [l.split("removed, data kept: ")[1] for l in self.run_tool("list").stdout.split("\n")
               if l.startswith("removed, data kept: ") and os.path.basename(l).startswith(name + "-")][0]
        dest = os.path.join(os.path.dirname(src), f"{name}-{stamp(days_ago)}")
        os.rename(src, dest)
        return dest

    def test_default_is_a_dry_run_and_calls_no_docker(self):
        self.instance("alice")
        old, new = self.backup_dir("alice", 20), self.backup_dir("alice", 1)
        p = self.ok("prune")
        self.assertIn(old, p.stdout)
        self.assertTrue(os.path.isdir(old) and os.path.isdir(new))
        self.assertIn("dry run", p.stdout)
        self.assertEqual(self.calls(), [])

    def test_apply_deletes_only_backups_older_than_the_retention(self):
        self.instance("alice")
        gone = [self.backup_dir("alice", 20), self.backup_dir("alice", 15), self.backup_dir("alice", 14.5, ".incomplete")]
        kept = [self.backup_dir("alice", 13), self.backup_dir("alice", 1)]
        self.ok("prune", "--apply")
        self.assertEqual([os.path.exists(p) for p in gone], [False] * 3)
        self.assertEqual([os.path.exists(p) for p in kept], [True] * 2)
        self.assertTrue(os.path.exists(self.path("alice", "data", "app.db")))
        self.assertEqual(self.calls(), [])

    def test_the_newest_backup_is_kept_even_when_old_and_this_is_reported(self):
        self.instance("alice")
        a, b = self.backup_dir("alice", 40), self.backup_dir("alice", 30)
        p = self.run_tool("prune", "--apply")
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)  # stale: newest is 30 days old
        self.assertFalse(os.path.exists(a))
        self.assertTrue(os.path.exists(b))
        self.assertIn("alice", p.stderr)

    def test_no_backup_at_all_for_an_instance_with_a_database_is_reported(self):
        self.instance("alice")
        self.instance("bruno", with_db=False)
        p = self.run_tool("prune")
        self.assertEqual(p.returncode, 1)
        self.assertIn("alice", p.stderr)
        self.assertNotIn("bruno", p.stderr)

    def test_a_fresh_backup_makes_it_clean(self):
        self.instance("alice")
        self.backup_dir("alice", 2)
        self.assertEqual(self.run_tool("prune", "--apply").returncode, 0)

    def test_restore_leftovers_expire_like_backups(self):
        self.instance("alice")
        self.backup_dir("alice", 1)
        old = [self.path("alice", f"data.before-restore-{stamp(20)}"), self.path("alice", f"data.restore-{stamp(20)}")]
        new = self.path("alice", f"data.before-restore-{stamp(2)}")
        for d in old + [new]:
            os.mkdir(d)
        self.ok("prune", "--apply")
        self.assertEqual([os.path.exists(d) for d in old], [False, False])
        self.assertTrue(os.path.exists(new))

    def test_removed_instances_are_deleted_after_the_grace_days(self):
        self.instance("alice")
        self.instance("bruno")
        a = self.removed_copy("alice", 4)
        b = self.removed_copy("bruno", 1)
        os.remove(self.log)  # the two `remove` calls above stopped the services; prune itself must call nothing
        self.assertIn(a, self.ok("prune").stdout)
        self.assertTrue(os.path.isdir(a))  # dry run
        p = self.ok("prune", "--apply")
        self.assertFalse(os.path.exists(a))
        self.assertTrue(os.path.isdir(b))
        self.assertIn("docker compose -p flh-invite-alice down", p.stdout)  # what the script cannot do
        self.assertEqual(self.calls(), [])

    def test_days_are_configurable_and_validated(self):
        self.instance("alice")
        mid = self.backup_dir("alice", 5)
        self.backup_dir("alice", 1)
        self.ok("prune", "--apply", "--keep-days", "3")
        self.assertFalse(os.path.exists(mid))
        for bad in (("--keep-days", "0"), ("--keep-days", "-1"), ("--removed-days", "x"), ("--max-backup-age-days", "0")):
            self.assertEqual(self.run_tool("prune", *bad).returncode, 2, bad)

    def test_a_removed_name_only_matches_the_exact_pattern(self):
        self.instance("alice")
        self.backup_dir("alice", 1)
        os.makedirs(self.path("removed"), mode=0o700)
        stranger = self.path("removed", "notes-from-owner")
        os.mkdir(stranger)
        self.ok("prune", "--apply")
        self.assertTrue(os.path.isdir(stranger))

    def test_a_symbolic_link_is_never_followed(self):
        self.instance("alice")
        self.instance("bruno")
        self.backup_dir("bruno", 20)
        self.backup_dir("bruno", 1)
        outside = os.path.join(self.tmp, "outside")
        os.mkdir(outside)
        with open(os.path.join(outside, "precious"), "w") as fh:
            fh.write("x")
        os.symlink(outside, self.path("alice", "data.backups"))
        p = self.run_tool("prune", "--apply")
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertTrue(os.path.exists(os.path.join(outside, "precious")))
        self.assertEqual(len(os.listdir(self.path("bruno", "data.backups"))), 1)  # the rest still pruned

    def test_a_symbolic_link_named_like_an_old_backup_is_not_followed(self):
        self.instance("alice")
        self.backup_dir("alice", 1)
        outside = os.path.join(self.tmp, "outside2")
        os.mkdir(outside)
        with open(os.path.join(outside, "precious"), "w") as fh:
            fh.write("x")
        link = self.path("alice", "data.backups", f"flh-{stamp(30)}")
        os.symlink(outside, link)
        p = self.run_tool("prune", "--apply")
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertTrue(os.path.exists(os.path.join(outside, "precious")))
        self.assertTrue(os.path.islink(link))

    def test_daily_directories_are_refused(self):
        daily = os.path.join(self.home, "flh-daily-data")
        backup = os.path.join(daily, "x.backups", f"flh-{stamp(30)}")  # once: stamp() reads the clock
        os.makedirs(backup)
        p = self.run_tool("prune", "--apply", root=daily)
        self.assertEqual(p.returncode, 2)
        self.assertTrue(os.path.isdir(backup))

    def test_an_unknown_root_is_refused(self):
        self.refused("prune", contains="no instance")


class BackupAll(Case):
    def test_backup_all_flag_equals_backup_all_and_skips_instances_without_a_database(self):
        for n in ("alice", "bruno"):
            self.ok("new", n)
        self.fake_database("alice")
        p = self.ok("backup", "--all")
        self.assertIn("bruno", p.stdout)  # skipped, said so
        self.assertEqual(len(os.listdir(self.path("alice", "data.backups"))), 1)
        self.assertFalse(os.path.exists(self.path("bruno", "data.backups")))
        projects = {c[c.index("-p") + 1] for c in self.calls() if c[:1] == ["compose"]}
        self.assertEqual(projects, {"flh-invite-alice"})

    def test_every_docker_argument_is_the_isolated_form(self):
        for n in ("alice", "bruno"):
            self.ok("new", n)
            self.fake_database(n)
        self.ok("backup", "--all")
        compose = os.path.join(os.path.realpath(os.path.join(HERE, "..", "..")), "compose.yaml")
        auth = os.path.join(os.path.realpath(os.path.join(HERE, "..", "..")), "compose.auth.yaml")
        verbs = []
        for c in self.calls():
            self.assertEqual(c[0], "compose", c)
            project = c[c.index("-p") + 1]
            name = project[len("flh-invite-"):]
            self.assertIn(name, ("alice", "bruno"))
            self.assertTrue(project.startswith("flh-invite-"), c)
            files = [c[i + 1] for i, a in enumerate(c) if a == "-f"]
            self.assertEqual(files[:2], [compose, self.path(name, "override.yaml")], c)
            self.assertLessEqual(set(files[2:]), {auth}, c)
            self.assertEqual(c[c.index("--env-file") + 1], self.path(name, "settings.env"), c)
            verb = c[c.index("--env-file") + 2]
            if verb not in ("config", "ps"):
                verbs.append((name, verb))
        self.assertEqual(verbs, [("alice", "stop"), ("bruno", "stop")])  # the fake reports "not running": no start

    def test_needs_a_name_or_all(self):
        self.ok("new", "alice")
        self.assertEqual(self.run_tool("backup").returncode, 2)
        self.assertEqual(self.run_tool("backup", "alice", "--all").returncode, 2)

    def test_one_failing_instance_does_not_stop_the_others_and_fails_the_run(self):
        for n in ("alice", "bruno", "chloe"):
            self.ok("new", n)
            self.fake_database(n)
        p = self.run_tool("backup", "--all", env={"FAKE_DOCKER_FAIL": "flh-invite-bruno"})
        self.assertEqual(p.returncode, 1)
        self.assertIn("bruno", p.stderr)
        for n in ("alice", "chloe"):
            self.assertEqual(len(os.listdir(self.path(n, "data.backups"))), 1, n)


SYSTEMD = os.path.join(HERE, "systemd", "render.py")


class Systemd(Case):
    def render(self, *args, want=0, out="units"):
        import subprocess
        cmd = [sys.executable, "-B", SYSTEMD, "--root", self.root, "--out", os.path.join(self.tmp, out)] + list(args)
        p = subprocess.run(cmd, capture_output=True, text=True, env=self.env, timeout=60)
        self.assertEqual(p.returncode, want, p.stdout + p.stderr)
        return p

    def read(self, name, out="units"):
        with open(os.path.join(self.tmp, out, name)) as fh:
            return fh.read()

    def test_four_units_with_the_defaults(self):
        self.ok("new", "alice")
        self.render()
        self.assertEqual(sorted(os.listdir(os.path.join(self.tmp, "units"))),
                         ["flh-invite-backup.service", "flh-invite-backup.timer",
                          "flh-invite-prune.service", "flh-invite-prune.timer"])
        svc = self.read("flh-invite-backup.service")
        self.assertIn("Type=oneshot", svc)
        self.assertIn(f"ExecStart=/usr/bin/python3 -B {os.path.join(os.path.realpath(os.path.join(HERE, '..', '..')), 'scripts/invite/flh_invite.py')}"
                      f" --root {self.root} backup --all", svc)
        prune = self.read("flh-invite-prune.service")
        self.assertIn(f"--root {self.root} prune --apply --keep-days 14 --removed-days 2", prune)
        self.assertIn("OnCalendar=weekly", self.read("flh-invite-backup.timer"))
        self.assertIn("OnCalendar=daily", self.read("flh-invite-prune.timer"))
        for t in ("flh-invite-backup.timer", "flh-invite-prune.timer"):
            self.assertIn("Persistent=true", self.read(t))
            self.assertIn("WantedBy=timers.target", self.read(t))
        self.assertEqual(self.calls(), [])

    def test_frequency_and_days_are_configurable(self):
        self.ok("new", "alice")
        self.render("--backup-calendar", "Sun *-*-* 03:30:00", "--prune-calendar", "*-*-* 04:15:00",
                    "--keep-days", "7", "--removed-days", "1")
        self.assertIn("OnCalendar=Sun *-*-* 03:30:00", self.read("flh-invite-backup.timer"))
        self.assertIn("OnCalendar=*-*-* 04:15:00", self.read("flh-invite-prune.timer"))
        self.assertIn("--keep-days 7 --removed-days 1", self.read("flh-invite-prune.service"))

    def test_bad_values_are_refused_and_write_nothing(self):
        self.ok("new", "alice")
        for bad in (("--backup-calendar", "weekly\nExecStart=/bin/evil"), ("--backup-calendar", "x%y"),
                    ("--keep-days", "0"), ("--removed-days", "31x"), ("--python", "relative/python3"),
                    ("--python", "/usr/bin/python3 --evil")):
            self.render(*bad, want=2)
            self.assertFalse(os.path.exists(os.path.join(self.tmp, "units")), bad)

    def test_existing_output_directory_and_daily_paths_are_refused(self):
        self.ok("new", "alice")
        os.makedirs(os.path.join(self.tmp, "units"))
        self.render(want=2)
        import subprocess
        daily = os.path.join(self.home, "flh-daily-data")
        p = subprocess.run([sys.executable, "-B", SYSTEMD, "--root", daily, "--out", os.path.join(self.tmp, "u2")],
                           capture_output=True, text=True, env=self.env)
        self.assertEqual(p.returncode, 2)
        p = subprocess.run([sys.executable, "-B", SYSTEMD, "--root", self.root, "--out", os.path.join(self.home, ".config", "flh", "u3")],
                           capture_output=True, text=True, env=self.env)
        self.assertEqual(p.returncode, 2)

    def test_units_are_user_units_and_do_not_use_privileges(self):
        self.ok("new", "alice")
        self.render()
        for f in os.listdir(os.path.join(self.tmp, "units")):
            text = self.read(f)
            self.assertNotIn("sudo", text)
            self.assertNotIn("User=", text)
            self.assertNotIn("multi-user.target", text)


if __name__ == "__main__":
    unittest.main()
