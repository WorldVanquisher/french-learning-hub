#!/usr/bin/env python3
"""A stand-in named `docker` for the local drill (scripts/invite/drill.py). NOT Docker.

drill.py puts it first on PATH, so that the real flh_invite.py and flh-daily.sh run unchanged while
"containers" are the locally built server as ordinary processes on loopback. It answers only the calls
flh-daily.sh makes. `compose config` is an emulation built from the settings file and compose.yaml's
variable names; it proves nothing about real Compose. It records every call in SHIM_STATE/calls.jsonl and
refuses an `up` whose pinned network overlaps another project's, as Docker does. Needs SHIM_SERVER (binary) and SHIM_STATE (dir).
"""
import ipaddress
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.request

argv = sys.argv[1:]
state = os.environ["SHIM_STATE"]
# INV2-004: every call is recorded, so drill.py can assert what was passed to "docker".
with open(os.path.join(state, "calls.jsonl"), "a") as _fh:
    _fh.write(json.dumps(argv) + "\n")


def opt(name):
    return [argv[i + 1] for i, a in enumerate(argv[:-1]) if a == name]


def settings(path):
    out = {}
    with open(path) as fh:
        for line in fh:
            line = line.rstrip("\n")
            if line.strip() and not line.startswith("#"):
                k, v = line.split("=", 1)
                out[k] = v.strip("'")
    return out


def record(project):
    try:
        with open(os.path.join(state, project + ".json")) as fh:
            return json.load(fh)
    except OSError:
        return None


def alive(rec):
    if not rec or not rec.get("pid"):
        return False
    try:
        with open(f"/proc/{rec['pid']}/stat") as fh:
            return fh.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


def save(project, rec):
    with open(os.path.join(state, project + ".json"), "w") as fh:
        json.dump(rec, fh)


def stop(project):
    rec = record(project)
    if not alive(rec):
        return
    os.kill(rec["pid"], signal.SIGTERM)
    for _ in range(150):
        if not alive(rec):
            return
        time.sleep(0.1)
    os.kill(rec["pid"], signal.SIGKILL)


def override_network():
    """subnet and gateway the generated override pins (a text match, not a YAML parser)."""
    with open(opt("-f")[1]) as fh:
        text = fh.read()
    subnet, gateway = re.search(r"subnet: *(\S+)", text), re.search(r"gateway: *(\S+)", text)
    return (subnet and subnet.group(1)), (gateway and gateway.group(1))


def claim_network(project):
    """Docker refuses a second network whose pool overlaps one it already has; emulate that on `up`."""
    subnet, _ = override_network()
    if not subnet:
        return True
    path = os.path.join(state, "networks.json")
    try:
        with open(path) as fh:
            nets = json.load(fh)
    except OSError:
        nets = {}
    mine = ipaddress.ip_network(subnet)
    for other, theirs in nets.items():
        if other != project and ipaddress.ip_network(theirs).overlaps(mine):
            print(f"Error response from daemon: Pool overlaps with other one on this address space ({project} vs {other})",
                  file=sys.stderr)
            return False
    nets[project] = subnet
    with open(path, "w") as fh:
        json.dump(nets, fh)
    return True


def start(project, env):
    repo = os.path.dirname(os.path.abspath(opt("-f")[0]))
    with open(os.path.join(repo, "compose.yaml")) as fh:
        forwarded = set(re.findall(r"^      ([A-Z][A-Z0-9_]*):", fh.read(), re.M))
    child = {k: v for k, v in env.items() if k in forwarded}
    if child.get("FLH_AUTH_PASSWORD_FILE", "").startswith("/run/flh-auth/"):
        child["FLH_AUTH_PASSWORD_FILE"] = os.path.join(env["FLH_AUTH_SECRETS_DIR"], os.path.basename(child["FLH_AUTH_PASSWORD_FILE"]))
    child.update(PATH="/usr/bin:/bin", HOME=state, LISTEN_HOST="127.0.0.1", PORT=env["FLH_HOST_PORT"],
                 DB_PATH=os.path.join(env["FLH_DATA_DIR"], "app.db"))
    with open(os.path.join(state, project + ".log"), "a") as log:
        p = subprocess.Popen([os.environ["SHIM_SERVER"]], env=child, cwd=state, stdin=subprocess.DEVNULL,
                             stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    save(project, {"pid": p.pid, "port": env["FLH_HOST_PORT"], "settings": opt("--env-file")[0], "repo": repo})


def main():
    if argv[:1] == ["inspect"]:
        rec = record(argv[-1])
        if not alive(rec):
            print("exited")
            return 0
        req = urllib.request.Request(f"http://127.0.0.1:{rec['port']}/readyz")
        try:
            with urllib.request.urlopen(req, timeout=2):
                print("healthy")
        except OSError:
            print("starting")
        return 0
    if argv[:1] != ["compose"]:
        print(f"shim: unsupported call: {argv}", file=sys.stderr)
        return 97
    project = opt("-p")[0]
    env_path = opt("--env-file")[0]
    env = settings(env_path)
    rest = argv[argv.index("--env-file") + 2:]
    verb = rest[0]
    if verb == "config" and "--environment" in rest:
        print("\n".join(f"{k}={v}" for k, v in env.items()))
    elif verb == "config":
        with open(opt("-f")[1]) as fh:
            image = re.search(r"image: *(\S+)", fh.read()).group(1)
        volumes = [{"target": "/data", "source": env["FLH_DATA_DIR"]},
                   {"target": "/run/flh-auth", "source": env.get("FLH_AUTH_SECRETS_DIR", "")}]
        subnet, gateway = override_network()
        print(json.dumps({"name": project, "services": {"app": {
            "image": image, "environment": env, "volumes": volumes, "user": env["FLH_UID"] + ":" + env["FLH_GID"],
            "ports": [{"published": env["FLH_HOST_PORT"]}]}},
            "networks": {"default": {"ipam": {"config": [{"subnet": subnet, "gateway": gateway}]}}}}))
    elif verb == "ps":
        # A process is never in Docker's state "created" (flh-daily.sh up removes such containers, UWA-002).
        if "created" in rest:
            pass
        elif alive(record(project)) or ("--status" not in rest and record(project)):
            print(project)
    elif verb == "build":  # the server binary is built by drill.py (SHIM_SERVER); nothing to build here
        pass
    elif verb in ("up", "start", "restart"):
        if verb == "up" and not claim_network(project):
            return 1
        stop(project)
        start(project, env)
    elif verb == "stop":
        stop(project)
    else:
        print(f"shim: unsupported compose command: {verb}", file=sys.stderr)
        return 97
    return 0


sys.exit(main())
