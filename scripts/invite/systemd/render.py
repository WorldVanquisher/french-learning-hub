#!/usr/bin/env python3
"""Render systemd USER units for the invite instances' backup and clean-up (standard library).

  python3 -B scripts/invite/systemd/render.py --out NEW_DIR [--root ROOT] [--backup-calendar weekly]
        [--prune-calendar daily] [--keep-days 14] [--removed-days 2] [--python /usr/bin/python3]

Writes flh-invite-backup.service/.timer and flh-invite-prune.service/.timer into NEW_DIR, which must not
exist. Installs, enables and starts nothing; docs/INVITE.md section 9 has the commands. Exit 0 ok, 2 refused.
"""
import argparse
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import flh_invite as invite  # noqa: E402

CALENDAR = re.compile(r"[A-Za-z0-9:*,./ -]{1,60}")  # systemd.time(7) calendar events; no %, quotes or newlines
SAFE_PATH = re.compile(r"/[A-Za-z0-9._/+-]+")


def template(name):
    with open(os.path.join(HERE, name + ".template")) as fh:
        return fh.read()


def fill(text, values):
    for key, value in values.items():
        text = text.replace(f"@{key}@", value)
    return text


def render(python, root, backup_calendar, prune_calendar, keep, removed):
    tool = os.path.join(invite.REPO, "scripts", "invite", "flh_invite.py")
    if not SAFE_PATH.fullmatch(tool):
        raise invite.Refused(f"the script path may only use letters, digits and . _ - + /: {tool}")
    common = {"PYTHON": python, "TOOL": tool, "ROOT": root}
    return {
        "flh-invite-backup.service": fill(template("flh-invite-backup.service"), common),
        "flh-invite-backup.timer": fill(template("flh-invite-backup.timer"), {"CALENDAR": backup_calendar}),
        "flh-invite-prune.service": fill(template("flh-invite-prune.service"),
                                         dict(common, KEEP=str(keep), REMOVED=str(removed))),
        "flh-invite-prune.timer": fill(template("flh-invite-prune.timer"), {"CALENDAR": prune_calendar}),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument("--backup-calendar", default="weekly")
    ap.add_argument("--prune-calendar", default="daily")
    ap.add_argument("--keep-days", type=int, default=14)
    ap.add_argument("--removed-days", type=int, default=2)
    ap.add_argument("--python", default="/usr/bin/python3")
    a = ap.parse_args(argv)
    try:
        for flag, value in (("--keep-days", a.keep_days), ("--removed-days", a.removed_days)):
            if not 1 <= value <= 365:
                raise invite.Refused(f"{flag} must be 1 to 365")
        for flag, value in (("--backup-calendar", a.backup_calendar), ("--prune-calendar", a.prune_calendar)):
            if not CALENDAR.fullmatch(value):
                raise invite.Refused(f"{flag} must be a systemd calendar event (letters, digits and : * , . / - and spaces): {value!r}")
        if not SAFE_PATH.fullmatch(a.python) or not os.path.isabs(a.python):
            raise invite.Refused(f"--python must be one absolute path without spaces: {a.python!r}")
        root = invite.resolve_root(a.root or os.environ.get("FLH_INVITE_ROOT") or os.path.expanduser("~/flh-invite"))
        if not os.path.isfile(os.path.join(root, invite.MARKER)):
            raise invite.Refused(f"no instance under {root}")
        if os.path.lexists(a.out):
            raise invite.Refused(f"--out must not exist yet: {a.out}")
        invite.check_not_daily(os.path.abspath(a.out))
        units = render(a.python, root, a.backup_calendar, a.prune_calendar, a.keep_days, a.removed_days)
        os.makedirs(a.out, mode=0o755)
        for name, text in units.items():
            with open(os.path.join(a.out, name), "x") as fh:
                fh.write(text)
        print(f"written to {a.out}: {', '.join(units)}\n(nothing installed, enabled or started; see docs/INVITE.md section 9)")
        return 0
    except invite.Refused as e:
        print(f"render: refused: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
