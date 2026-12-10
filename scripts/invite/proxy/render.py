#!/usr/bin/env python3
"""Render the nginx and Cloudflare Tunnel configuration of the active invited instances (standard library).

  python3 -B scripts/invite/proxy/render.py --out NEW_DIR [--root ROOT] [--listen 127.0.0.1:18080]

Reads each instance's instance.json (name, host, port; no secret) and writes flh-invite.conf and
cloudflared.yml into NEW_DIR, which must not exist. Installs and reloads nothing. nginx listens on
loopback only; another address is refused. Exit 0 ok, 2 refused.
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import flh_invite as invite  # noqa: E402


def template(name):
    with open(os.path.join(HERE, name)) as fh:
        return fh.read()


def render(instances, listen):
    """instances: [(name, host, port)] -> (nginx text, cloudflared text)."""
    nginx = template("nginx-http.conf.template").replace("@LISTEN@", listen)
    rules = ""
    for name, host, port in instances:
        block = template("nginx-server.conf.template")
        for key, value in (("@NAME@", name), ("@LISTEN@", listen), ("@HOST@", host), ("@PORT@", str(port))):
            block = block.replace(key, value)
        nginx += block
        rules += f"  - hostname: {host}\n    service: http://{listen}\n"
    return nginx, template("cloudflared.yml.template").replace("@RULES@", rules)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument("--listen", default="127.0.0.1:18080")
    a = ap.parse_args(argv)
    try:
        host, _, port = a.listen.rpartition(":")
        if host != "127.0.0.1" or not port.isdigit() or not 1024 <= int(port) <= 65535 or int(port) == invite.DAILY_PORT:
            raise invite.Refused(f"--listen must be 127.0.0.1:PORT (1024-65535, not {invite.DAILY_PORT}): {a.listen}")
        root = invite.resolve_root(a.root or os.environ.get("FLH_INVITE_ROOT") or os.path.expanduser("~/flh-invite"))
        instances = []
        for name in invite.active_names(root):
            _, meta, _ = invite.load_instance(root, name)
            if not invite.HOST.fullmatch(meta["host"]) or not 1024 <= meta["port"] <= 65535:
                raise invite.Refused(f"instance {name}: bad host or port in instance.json")
            if meta["port"] == int(port):
                raise invite.Refused(f"instance {name} already uses the proxy's port {port}")
            instances.append((name, meta["host"], meta["port"]))
        if not instances:
            raise invite.Refused(f"no instance under {root}")
        if os.path.lexists(a.out):
            raise invite.Refused(f"--out must not exist yet: {a.out}")
        invite.check_not_daily(os.path.abspath(a.out))
        nginx, tunnel = render(instances, a.listen)
        os.makedirs(a.out)
        for fname, text in (("flh-invite.conf", nginx), ("cloudflared.yml", tunnel)):
            with open(os.path.join(a.out, fname), "x") as fh:
                fh.write(text)
        for name, h, p in instances:
            print(f"{name}: https://{h}/ -> nginx {a.listen} -> 127.0.0.1:{p}")
        print(f"written to {a.out} (nothing installed or reloaded)")
        return 0
    except invite.Refused as e:
        print(f"render: refused: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
