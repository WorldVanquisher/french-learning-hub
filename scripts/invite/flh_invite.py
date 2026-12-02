#!/usr/bin/env python3
"""Invite-only instances: one private FLH instance per invited person (standard library).

  python3 -B scripts/invite/flh_invite.py new NAME [--host NAME.example.org] [--base-domain DOMAIN]
                                          [--trusted-proxies LIST] [--port-range FIRST-LAST]
                                          [--subnet-pool 10.x.0.0/16]
  python3 -B scripts/invite/flh_invite.py list
  python3 -B scripts/invite/flh_invite.py check|up|upgrade|stop|logs NAME|all [--allow-ai]
  python3 -B scripts/invite/flh_invite.py backup NAME | --all
  python3 -B scripts/invite/flh_invite.py prune [--apply] [--keep-days 14] [--removed-days 2] [--max-backup-age-days 10]
  python3 -B scripts/invite/flh_invite.py restore NAME BACKUP_DIR [--allow-ai]
  python3 -B scripts/invite/flh_invite.py remove NAME     (stops it; keeps data and backups)
  python3 -B scripts/invite/flh_invite.py recover NAME    (puts a removed instance back)
  python3 -B scripts/invite/flh_invite.py purge NAME      (deletes a removed instance for good)

Instances live under --root (or $FLH_INVITE_ROOT, default ~/flh-invite). Every Docker action goes
through scripts/daily/flh-daily.sh in its isolated mode, with this instance's own settings file, Compose
project (flh-invite-NAME) and image (flh-invite-NAME:local). This tool never runs docker itself, never
reads the owner's daily settings or data, and refuses any root that is, contains or sits inside them.
up, upgrade and restore refuse a service address (*_BASE_URL, QDRANT_URL) in the instance's settings that
is not https on a public address; host names are resolved on this host (FLH-160).

new, list, recover, purge and prune call nothing. The password of a new instance is written only to
ROOT/NAME/auth/password (0600) and never printed. See docs/INVITE.md.

Exit: 0 done, 1 an operation failed, 2 usage or refused (nothing was changed).
"""
import argparse
import contextlib
import datetime
import fcntl
import ipaddress
import json
import os
import pwd
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time

REPO = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DAILY_SCRIPT = os.path.join(REPO, "scripts", "daily", "flh-daily.sh")
DAILY_PROJECT = "french-learning-hub"
DAILY_PORT = 8080
MARKER = ".flh-invite-root"
FORMAT = "flh-invite-instance/v1"
DEFAULT_BASE_DOMAIN = "vanquisher.world"
DEFAULT_PORTS = "18201-18299"
# INV2-001: each instance's Compose network is pinned to one /28 inside this pool, chosen by the instance
# number. The pool is outside Docker's default address pools (172.17-31/16, 192.168/16 in /20 blocks) and
# the usual home ranges (192.168.x, 10.0.0.x, 10.0.1.x, 10.1.1.x, 10.10.x); docs/INVITE.md section 4.
# The published loopback port reaches the container from the network's gateway address, so that gateway,
# as a /32, is what FLH_AUTH_TRUSTED_PROXIES names (--trusted-proxies replaces it on purpose).
DEFAULT_SUBNET_POOL = "10.250.0.0/16"
BLOCK = 16  # a /28
NAME = re.compile(r"[a-z](?:[a-z0-9]|-(?=[a-z0-9])){1,23}")
RESERVED = {"all", "daily", "demo", "app", "removed", "flh", "www", DAILY_PROJECT}
HOST = re.compile(r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]")
# No backslash before the closing quote: Compose may read \\' as a quote inside the value and go on to later lines.
SETTING = re.compile(r"([A-Z][A-Z0-9_]*)=([^'\"]*|'(?:[^']*[^'\\])?')")
PROVIDERS_OFF = ("EXTRACTOR_PROVIDER", "SUGGESTION_PROVIDER", "LISTENING_PROVIDER", "READING_PROVIDER",
                 "WRITING_PROVIDER", "SPEAKING_PROVIDER", "SPEAKING_TRANSCRIPTION_PROVIDER", "EMBEDDING_PROVIDER",
                 "SEMANTIC_SEARCH", "LISTENING_PLAYLIST_SOURCE", "LISTENING_AUTO_PREPARE", "LISTENING_NOTIFY")
# FLH-160: every setting compose.yaml passes on as an address the service sends requests to (a test
# compares this list with compose.yaml). An invited instance may only name public https addresses.
SERVICE_URLS = ("OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "EMBEDDING_BASE_URL", "SPEAKING_TRANSCRIPTION_BASE_URL",
                "YOUTUBE_API_BASE_URL", "TELEGRAM_API_BASE_URL", "QDRANT_URL")
# ASCII only and no user name, query, fragment, backslash, space or `$`: what is checked here has to be
# what Compose passes on and what the service's URL reader dials.
SERVICE_URL = re.compile(r"https://(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::([0-9]{1,5}))?(?:/[a-z0-9._~%/:@+,;=-]*)?",
                         re.IGNORECASE | re.ASCII)
LOCAL_SUFFIXES = ("localhost", "local", "internal", "ts.net")
# Spelled out rather than taken from ipaddress.is_global, whose answers differ between Python versions.
NOT_PUBLIC_V4 = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24",
    "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
    "224.0.0.0/4", "240.0.0.0/4"))
# For IPv6 only global unicast can be public, which leaves out ::, ::1, fc00::/7 (Tailscale's
# fd7a:115c:a1e0::/48 included), fe80::/10, multicast and the IPv4-mapped and NAT64 forms.
GLOBAL_V6 = ipaddress.ip_network("2000::/3")
NOT_PUBLIC_V6 = tuple(ipaddress.ip_network(n) for n in ("2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"))


class Refused(Exception):
    """Nothing was changed."""


class Failed(Exception):
    """An operation started and did not finish."""


# ---- Never the daily instance ------------------------------------------------

def _inside(path, parent):
    return path == parent or path.startswith(parent.rstrip("/") + "/")


def check_not_daily(path, env=os.environ):
    """Refuse a path that is, sits inside, or contains the daily data or settings directory."""
    real = os.path.realpath(path)
    homes = {pwd.getpwuid(os.getuid()).pw_dir}
    if env.get("HOME"):
        homes.add(env["HOME"])
    protected = [os.path.join(h, rel) for h in homes for rel in ("flh-daily-data", os.path.join(".config", "flh"))]
    if env.get("FLH_DAILY_ENV"):
        protected.append(os.path.abspath(env["FLH_DAILY_ENV"]))  # the file: its directory may be shared
    for p in protected:
        p = os.path.realpath(p)
        if _inside(real, p) or _inside(p, real):
            raise Refused(f"{path} overlaps the daily instance's data or settings ({p}); choose a separate directory")
    if any(part.startswith("flh-daily-data") for part in real.split("/")):
        raise Refused(f"{path} looks like a daily data directory (flh-daily-data*); choose a separate directory")


def resolve_root(value):
    if not os.path.isabs(value):
        raise Refused(f"the instance root must be an absolute path: {value}")
    check_not_daily(value)
    real = os.path.realpath(value)
    if _inside(real, REPO) or _inside(REPO, real):
        raise Refused(f"the instance root must be outside the repository and must not contain it: {value}")
    if re.search(r"[^A-Za-z0-9._/+-]", real):
        # The path is written into a Compose settings file; $, quotes and spaces would change its meaning.
        raise Refused(f"the instance root may only use letters, digits and . _ - + /: {value}")
    if os.path.exists(real):
        if not os.path.isdir(real):
            raise Refused(f"the instance root is not a directory: {value}")
        if os.listdir(real) and not os.path.isfile(os.path.join(real, MARKER)):
            raise Refused(f"{value} is not empty and is not an instance root (no {MARKER}); choose a new directory")
        st = os.stat(real)
        if os.listdir(real) and (st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) & 0o077):
            raise Refused(f"the instance root must be yours and private (chmod 700 {value})")
    return real


# ---- Files -------------------------------------------------------------------

def write_private(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as fh:
        os.fchmod(fh.fileno(), 0o600)
        fh.write(text)


def make_private_dir(path):
    os.mkdir(path, 0o700)
    os.chmod(path, 0o700)


@contextlib.contextmanager
def locked(root):
    """One writer of the root at a time."""
    fd = os.open(os.path.join(root, MARKER), os.O_RDWR)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def override_text(name, subnet, gateway):
    return (f"# Generated by scripts/invite/flh_invite.py for instance {name}; do not edit.\n"
            "services:\n"
            "  app:\n"
            f"    image: flh-invite-{name}:local\n"
            "networks:\n"
            "  default:\n"
            "    ipam:\n"
            "      config:\n"
            f"        - subnet: {subnet}\n"
            f"          gateway: {gateway}\n")


def settings_text(name, inst, port, host, proxies):
    lines = [
        f"# French Learning Hub, invited instance {name}. Generated by scripts/invite/flh_invite.py.",
        "# AI is off and there is no key. The password is in auth/password, never here.",
        f"FLH_DATA_DIR={inst}/data",
        f"FLH_UID={os.getuid()}",
        f"FLH_GID={os.getgid()}",
        f"FLH_HOST_PORT={port}",
        f"HTTP_ALLOWED_HOSTS={host}",
        f"HTTP_TRUSTED_ORIGINS=https://{host}",
        "FLH_AUTH_MODE=session",
        f"FLH_AUTH_SECRETS_DIR={inst}/auth",
        "FLH_AUTH_PASSWORD_FILE=/run/flh-auth/password",
        "FLH_AUTH_COOKIE_SECURE=always",
        f"FLH_AUTH_TRUSTED_PROXIES={proxies}",
        "AI_PROVIDER=rule-based",
    ]
    lines += [f"{key}=disabled" for key in PROVIDERS_OFF]
    return "\n".join(lines) + "\n"


# ---- Instances ---------------------------------------------------------------

def check_name(name):
    if not NAME.fullmatch(name) or name in RESERVED:
        raise Refused(f"bad instance name {name!r}: 2-24 lowercase letters, digits and single hyphens, "
                      f"starting with a letter; not one of {', '.join(sorted(RESERVED))}")


def active_names(root):
    if not os.path.isdir(root):
        return []
    return sorted(n for n in os.listdir(root)
                  if NAME.fullmatch(n) and n not in RESERVED and os.path.isdir(os.path.join(root, n)))


def removed_copies(root, name=None):
    base = os.path.join(root, "removed")
    if os.path.islink(base):
        raise Refused(f"{base} is a symbolic link; refused")
    if not os.path.isdir(base):
        return []
    pattern = re.compile((re.escape(name) if name else NAME.pattern) + r"-\d{8}T\d{6}Z(?:-\d+)?")
    return sorted(os.path.join(base, n) for n in os.listdir(base) if pattern.fullmatch(n))


def read_meta(inst):
    try:
        with open(os.path.join(inst, "instance.json")) as fh:
            meta = json.load(fh)
        if meta.get("format") != FORMAT or not isinstance(meta.get("port"), int) or not isinstance(meta.get("host"), str):
            raise ValueError("unexpected content")
        return meta
    except (OSError, ValueError) as e:
        raise Refused(f"{inst}/instance.json is missing or not valid: {e}")


def used_ports(root):
    """Ports ever given out: the ledger plus every instance still on disk."""
    ports = set()
    try:
        with open(os.path.join(root, MARKER)) as fh:
            ports.update(int(line.split()[1]) for line in fh if line.startswith("port "))
    except OSError:
        pass
    for inst in [os.path.join(root, n) for n in active_names(root)] + removed_copies(root):
        ports.add(read_meta(inst)["port"])
    return ports


def used_hosts(root):
    return {read_meta(i)["host"] for i in [os.path.join(root, n) for n in active_names(root)] + removed_copies(root)}


def parse_range(value):
    m = re.fullmatch(r"(\d+)-(\d+)", value)
    if not m or not 1024 <= int(m[1]) <= int(m[2]) <= 65535:
        raise Refused(f"--port-range must be FIRST-LAST between 1024 and 65535: {value}")
    first, last = int(m[1]), int(m[2])
    if first <= DAILY_PORT <= last:
        raise Refused(f"--port-range must not include the daily instance's port {DAILY_PORT}")
    return range(first, last + 1)


def pick_port(root, ports):
    taken = used_ports(root)
    for port in ports:
        if port in taken:
            continue
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
        return port
    raise Refused("no free port in the range; choose another --port-range")


def parse_pool(value):
    try:
        if not re.fullmatch(r"[0-9./]+", value):
            raise ValueError
        pool = ipaddress.ip_network(value, strict=True)
        if pool.version != 4 or not pool.subnet_of(ipaddress.ip_network("10.0.0.0/8")) or not 16 <= pool.prefixlen <= 26:
            raise ValueError
    except ValueError:
        raise Refused(f"--subnet-pool must be one IPv4 network inside 10.0.0.0/8 with a prefix of /16 to /26: {value!r}")
    return pool


def block_net(pool, index):
    return ipaddress.ip_network((int(pool.network_address) + index * BLOCK, 28))


def host_routes():
    """IPv4 networks the host already routes (Linux /proc/net/route), without the default route."""
    path = os.environ.get("FLH_INVITE_ROUTES") or "/proc/net/route"
    nets = []
    try:
        with open(path) as fh:
            for line in list(fh)[1:]:
                f = line.split()
                dest, mask = int.from_bytes(bytes.fromhex(f[1]), "little"), int.from_bytes(bytes.fromhex(f[7]), "little")
                if mask:
                    nets.append(ipaddress.ip_network((dest, bin(mask).count("1")), strict=False))
    except (OSError, ValueError, IndexError):
        pass
    return nets


def instance_network(meta):
    """(index, subnet, gateway) of an instance, validated; Refused for one made before fixed subnets."""
    try:
        index, subnet, gateway = meta["index"], ipaddress.ip_network(meta["subnet"], strict=True), meta["gateway"]
        if (not isinstance(index, int) or subnet.version != 4 or subnet.prefixlen != 28
                or ipaddress.ip_address(gateway) != subnet.network_address + 1):
            raise ValueError
    except (KeyError, ValueError, TypeError):
        raise Refused("instance.json has no valid fixed subnet (index, subnet, gateway); an instance made before "
                      "fixed subnets has to be recreated (docs/INVITE.md section 4)")
    return index, subnet, str(ipaddress.ip_address(gateway))


def used_indexes(root):
    out = set()
    try:
        with open(os.path.join(root, MARKER)) as fh:
            out.update(int(line.split()[1]) for line in fh if line.startswith("subnet "))
    except OSError:
        pass
    return out


def instance_dirs(root):
    return [os.path.join(root, n) for n in active_names(root)] + removed_copies(root)


def pick_subnet(root, pool):
    taken = used_indexes(root)
    nets = []
    for inst in instance_dirs(root):
        m = read_meta(inst)
        if isinstance(m.get("index"), int):
            taken.add(m["index"])
        if m.get("subnet"):
            nets.append(ipaddress.ip_network(m["subnet"], strict=False))
    nets += host_routes()
    for index in range(1, pool.num_addresses // BLOCK):
        net = block_net(pool, index)
        if index not in taken and not any(net.overlaps(n) for n in nets):
            return index, net
    raise Refused("no free /28 subnet in the pool (all used by instances or already routed on this host); "
                  "choose another --subnet-pool")


def check_proxies(value):
    out = []
    try:
        if not re.fullmatch(r"[0-9a-fA-F:./, ]+", value):
            raise ValueError
        for part in value.split(","):
            net = ipaddress.ip_network(part.strip(), strict=False)
            if net.prefixlen < (8 if net.version == 4 else 32):
                raise ValueError
            out.append(part.strip())
    except ValueError:
        raise Refused(f"--trusted-proxies must be IP addresses or narrow CIDR prefixes, comma separated: {value!r}")
    return ",".join(out)


def cmd_new(root, a):
    check_name(a.name)
    host = a.host or f"flh-{a.name}.{a.base_domain}"
    if not HOST.fullmatch(host):
        raise Refused(f"bad host name {host!r}: a lowercase DNS name with a dot, without scheme, port or wildcard")
    proxies = check_proxies(a.trusted_proxies) if a.trusted_proxies else None
    ports = parse_range(a.port_range)
    pool = parse_pool(a.subnet_pool)
    inst = os.path.join(root, a.name)
    if os.path.lexists(inst):
        raise Refused(f"instance {a.name} already exists: {inst}")
    if removed_copies(root, a.name):
        raise Refused(f"a removed instance named {a.name} still has data under {root}/removed; recover or purge it first")
    if not os.path.isdir(root):
        os.makedirs(root, mode=0o700)
    if not os.listdir(root):
        os.chmod(root, 0o700)
        write_private(os.path.join(root, MARKER), "# flh-invite instance root; ports ever assigned follow\n")
    with locked(root):
        if os.path.lexists(inst):
            raise Refused(f"instance {a.name} already exists: {inst}")
        if host in used_hosts(root):
            raise Refused(f"the host {host} already belongs to another instance")
        port = pick_port(root, ports)
        index, net = pick_subnet(root, pool)
        gateway = str(net.network_address + 1)
        override = proxies is not None
        proxies = proxies or f"{gateway}/32"
        stage = tempfile.mkdtemp(prefix=f".new-{a.name}-", dir=root)
        try:
            for sub in ("data", "auth"):
                make_private_dir(os.path.join(stage, sub))
            write_private(os.path.join(stage, "auth", "password"), secrets.token_urlsafe(24) + "\n")
            write_private(os.path.join(stage, "settings.env"), settings_text(a.name, inst, port, host, proxies))
            write_private(os.path.join(stage, "override.yaml"), override_text(a.name, str(net), gateway))
            meta = {"format": FORMAT, "name": a.name, "project": f"flh-invite-{a.name}", "port": port, "host": host,
                    "index": index, "subnet": str(net), "gateway": gateway, "trusted_proxies": proxies,
                    "trusted_proxies_override": override, "created_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
            write_private(os.path.join(stage, "instance.json"), json.dumps(meta, indent=1) + "\n")
            with open(os.path.join(root, MARKER), "a") as fh:
                fh.write(f"port {port}\nsubnet {index}\n")
            os.rename(stage, inst)
        finally:
            if os.path.isdir(stage):
                shutil.rmtree(stage)
    print(f"created instance {a.name}\n  directory: {inst}\n  address:   https://{host}/ -> http://127.0.0.1:{port}/\n"
          f"  password:  in {inst}/auth/password (not shown; give it to this person privately)\n"
          f"  AI:        off, no key\nnext: python3 -B scripts/invite/flh_invite.py up {a.name}")
    return 0


def read_settings(path):
    """KEY=value lines only: anything Compose might read differently from us is refused."""
    out = {}
    with open(path) as fh:
        for number, line in enumerate(fh.read().split("\n"), 1):
            if not line.strip() or line.startswith("#"):
                continue
            m = SETTING.fullmatch(line)
            if not m:
                raise Refused(f"{path} line {number}: only KEY=value lines (a quoted value in single quotes) are accepted")
            if m[1] in out:
                raise Refused(f"{path} line {number}: {m[1]} is set twice")
            out[m[1]] = m[2]
    return out


def load_instance(root, name):
    """Structural checks made before every flh-daily.sh call: this instance's own files, nothing else."""
    check_name(name)
    inst = os.path.join(root, name)
    if os.path.islink(inst):
        raise Refused(f"{inst} is a symbolic link; an instance is a real directory")
    if not os.path.isdir(inst):
        raise Refused(f"no instance named {name} under {root}")
    for rel in ("data", "auth", "settings.env", "override.yaml", "instance.json", "auth/password",
                "data.backups", "data/app.db", "data/app.db-wal", "data/app.db-shm"):
        if os.path.islink(os.path.join(inst, rel)):
            raise Refused(f"{inst}/{rel} is a symbolic link; refused")
    for rel in ("data", "auth"):
        if not os.path.isdir(os.path.join(inst, rel)):
            raise Refused(f"{inst}/{rel} is missing")
    meta = read_meta(inst)
    if meta.get("name") != name or meta.get("project") != f"flh-invite-{name}" or meta["port"] == DAILY_PORT:
        raise Refused(f"{inst}/instance.json does not describe instance {name} (name, project or port changed)")
    _, subnet, gateway = instance_network(meta)
    if not isinstance(meta.get("trusted_proxies"), str) or (
            not meta.get("trusted_proxies_override") and meta["trusted_proxies"] != f"{gateway}/32"):
        raise Refused(f"{inst}/instance.json: trusted_proxies must be {gateway}/32 unless it was chosen at creation")
    try:
        with open(os.path.join(inst, "override.yaml")) as fh:
            if fh.read() != override_text(name, subnet, gateway):
                raise Refused(f"{inst}/override.yaml was changed; it must be the generated override")
        settings = read_settings(os.path.join(inst, "settings.env"))
    except OSError as e:
        raise Refused(f"cannot read the instance files: {e}")
    for key in settings:
        if key.startswith(("COMPOSE_", "DOCKER_")) or key == "FLH_QDRANT_DIR":
            raise Refused(f"{inst}/settings.env must not set {key}")
    for key, want in (("FLH_DATA_DIR", f"{inst}/data"), ("FLH_AUTH_SECRETS_DIR", f"{inst}/auth"),
                      ("FLH_HOST_PORT", str(meta["port"]))):
        if settings.get(key) != want:
            raise Refused(f"{inst}/settings.env: {key} must be {want}")
    return inst, meta, settings


def is_public(address):
    if address.version == 4:
        return not any(address in n for n in NOT_PUBLIC_V4)
    return address in GLOBAL_V6 and not any(address in n for n in NOT_PUBLIC_V6)


def service_url_problem(value):
    """Why an invited instance must not send requests to this address, or None. Never quotes the value.
    A host name is resolved here, on the host; every answer has to be public."""
    if not value.lower().startswith("https://"):
        return "it must start with https:// (the request carries a key or the person's own text)"
    plain = "it must be a plain https:// URL: ASCII host, optional port and path, nothing else"
    m = SERVICE_URL.fullmatch(value)
    if not m or (m[2] and not 1 <= int(m[2]) <= 65535):
        return plain
    host, port = m[1].lower(), int(m[2] or 443)
    if host.startswith("["):
        try:
            address = ipaddress.IPv6Address(host[1:-1])
        except ValueError:
            return plain
        return None if is_public(address) else "it is not a public address"
    host = host[:-1] if host.endswith(".") else host
    labels = host.split(".")
    if not all(labels):
        return plain
    if re.fullmatch(r"[0-9]+|0x[0-9a-f]*", labels[-1]):
        try:
            address = ipaddress.IPv4Address(host)
        except ValueError:
            return "it is an IP address in a numeric form other than four plain decimal numbers"
        return None if is_public(address) else "it is not a public address"
    if len(labels) == 1 or any(host == s or host.endswith("." + s) for s in LOCAL_SUFFIXES):
        return "it is a local or private host name"
    try:
        answers = [a[4][0] for a in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]
    except (OSError, UnicodeError):
        answers = []
    if not answers:
        return "its host name cannot be resolved here, so where it leads cannot be checked"
    for answer in answers:
        try:
            public = is_public(ipaddress.ip_address(answer.split("%")[0]))
        except ValueError:
            public = False
        if not public:
            return "its host name resolves to an address that is not public"
    return None


def check_service_urls(name, settings):
    """FLH-160: refused whether or not the provider that would use the address is on; no flag allows it."""
    problems = []
    for key in SERVICE_URLS:
        value = settings.get(key, "")
        if value.startswith("'"):
            value = value[1:-1]
        reason = service_url_problem(value) if value else None
        if reason:
            problems.append(f"{key} is refused: {reason}; delete the {key} line from settings.env (the built-in "
                            "default then applies, where there is one) or write a public https:// address")
    if problems:
        raise Refused(f"instance {name}: an invited instance sends requests only to public https addresses, "
                      "with or without --allow-ai\n  " + "\n  ".join(problems))


def check_exposure(name, meta, settings, allow_ai):
    """Checks made before a command that starts or recreates the service."""
    for key, want in (("FLH_AUTH_MODE", "session"), ("FLH_AUTH_COOKIE_SECURE", "always"),
                      ("FLH_AUTH_PASSWORD_FILE", "/run/flh-auth/password"),
                      ("HTTP_ALLOWED_HOSTS", meta["host"]), ("HTTP_TRUSTED_ORIGINS", f"https://{meta['host']}"),
                      ("FLH_AUTH_TRUSTED_PROXIES", meta["trusted_proxies"])):
        if settings.get(key) != want:
            raise Refused(f"instance {name}: settings.env must have {key}={want}")
    # `local` is a transcription service the operator runs for their own instance: no flag sends an
    # invited person's recording there. An allowlist, so another spelling of the value is refused too.
    if settings.get("SPEAKING_TRANSCRIPTION_PROVIDER", "").strip("'") not in ("", "disabled", "openai"):
        raise Refused(f"instance {name}: SPEAKING_TRANSCRIPTION_PROVIDER must be disabled or openai; a local "
                      "transcription service is the operator's own and takes no invited person's recording, "
                      "with or without --allow-ai")
    on = [k for k in PROVIDERS_OFF if settings.get(k, "") not in ("", "disabled")]
    if settings.get("AI_PROVIDER") != "rule-based":
        on.insert(0, "AI_PROVIDER")
    on += [k for k, v in settings.items() if v not in ("", "''") and k.endswith(("API_KEY", "BOT_TOKEN"))]
    if on and not allow_ai:
        raise Refused(f"instance {name}: AI or an outside service is configured ({', '.join(on)}); "
                      "pass --allow-ai only if you decided this person gets it with their own key and spending limit")
    check_service_urls(name, settings)  # last: the only check that asks the resolver


def daily(inst, *args):
    """Run flh-daily.sh in isolated mode for one instance."""
    env = {k: v for k, v in os.environ.items() if not k.startswith(("FLH_", "COMPOSE_"))}
    env.update(FLH_DAILY_ENV=os.path.join(inst, "settings.env"),
               FLH_COMPOSE_PROJECT=f"flh-invite-{os.path.basename(inst)}",
               FLH_COMPOSE_OVERRIDE=os.path.join(inst, "override.yaml"))
    sys.stdout.flush()
    code = subprocess.run(["bash", DAILY_SCRIPT] + list(args), env=env, stdin=subprocess.DEVNULL).returncode
    if code:
        raise Failed(f"flh-daily.sh {args[0]} failed for {os.path.basename(inst)} (exit {code}); see the message above")


def backups_of(inst):
    base = inst + "/data.backups"
    if not os.path.isdir(base):
        return []
    return sorted(os.path.join(base, n) for n in os.listdir(base))


def operate(root, command, name, allow_ai, skip_empty=False):
    inst, meta, settings = load_instance(root, name)
    if command in ("up", "upgrade"):
        check_exposure(name, meta, settings, allow_ai)
    if command == "backup" and skip_empty and not os.path.exists(f"{inst}/data/app.db"):
        print(f"== backup {name}: skipped, no database yet (never started)", flush=True)
        return
    print(f"== {command} {name}", flush=True)
    if command == "upgrade":
        if os.path.exists(f"{inst}/data/app.db"):
            daily(inst, "backup")
            # up takes its own backup when migrations are pending; names have one-second resolution.
            time.sleep(1.1)
        daily(inst, "up")
    else:
        daily(inst, command)


def cmd_operate(root, a):
    if a.name != "all":
        operate(root, a.command, a.name, a.allow_ai)
        return 0
    names = active_names(root)
    if not names:
        raise Refused(f"no instance under {root}")
    failed = []
    for i, name in enumerate(names):
        try:
            operate(root, a.command, name, a.allow_ai, skip_empty=True)
        except (Refused, Failed) as e:
            print(f"flh-invite: {e}", file=sys.stderr)
            failed.append(name)
            if a.command == "upgrade":
                rest = names[i + 1:]
                print(f"flh-invite: upgrade stopped at {name}; not attempted: {', '.join(rest) or 'none'}", file=sys.stderr)
                break
    if failed:
        print(f"flh-invite: {a.command} failed for: {', '.join(failed)}", file=sys.stderr)
        return 1
    print(f"{a.command}: {len(names)} instance(s) done")
    return 0


def cmd_restore(root, a):
    inst, meta, settings = load_instance(root, a.name)
    check_exposure(a.name, meta, settings, a.allow_ai)
    backup = os.path.realpath(a.backup)
    if os.path.dirname(backup) != f"{inst}/data.backups" or not os.path.isdir(backup):
        raise Refused(f"restore only takes one of this instance's own backups, a directory in {inst}/data.backups "
                      "(copy an off-machine backup back there first, after checking whose it is)")
    if any(os.path.islink(os.path.join(backup, n)) for n in os.listdir(backup)):
        raise Refused("the backup holds a symbolic link; refused")
    daily(inst, "restore", backup)
    return 0


def confirm(prompts):
    for question, expected in prompts:
        print(question, end=" ", flush=True)
        answer = sys.stdin.readline()
        print()
        if answer.rstrip("\n") != expected:
            raise Refused("not confirmed; nothing was changed")


def cmd_list(root, a):
    names = active_names(root)
    if not names:
        print(f"no instances under {root}")
    else:
        print(f"{'name':<24} {'port':<6} {'database':<9} {'backups':<8} {'latest backup':<24} {'subnet':<16} host")
    for name in names:
        try:
            inst, meta, _ = load_instance(root, name)
        except Refused as e:
            print(f"{name:<24} BROKEN: {e}")
            continue
        backups = backups_of(inst)
        latest = os.path.basename(backups[-1]) if backups else "-"
        print(f"{name:<24} {meta['port']:<6} {'yes' if os.path.exists(inst + '/data/app.db') else 'no':<9} "
              f"{len(backups):<8} {latest:<24} {meta.get('subnet', '-'):<16} {meta['host']}")
    for copy in removed_copies(root):
        print(f"removed, data kept: {copy}")
    if names:
        print("(whether a service is running is not checked here)")
    return 0


def cmd_remove(root, a):
    inst, _, _ = load_instance(root, a.name)
    removed_copies(root)  # refuses a linked removed/ before anything is stopped or moved
    backups = backups_of(inst)
    print(f"remove {a.name}: stops the service and moves {inst} to {root}/removed/. Data and backups are KEPT.\n"
          f"backups now: {len(backups)}")
    for b in backups:
        print(f"  {b}")
    confirm([(f"Type the instance name ({a.name}) to continue:", a.name), ("Type remove to confirm:", "remove")])
    with locked(root):
        daily(inst, "stop")
        base = os.path.join(root, "removed")
        if not os.path.isdir(base):
            make_private_dir(base)
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        dest, n = os.path.join(base, f"{a.name}-{stamp}"), 1
        while os.path.lexists(dest):
            n += 1
            dest = os.path.join(base, f"{a.name}-{stamp}-{n}")
        os.rename(inst, dest)
    print(f"removed. Kept at {dest}")
    for what in ("data", "data.backups"):
        if os.path.isdir(os.path.join(dest, what)):
            print(f"  {os.path.join(dest, what)}")
    for b in backups:
        print(f"  backup: {dest}/data.backups/{os.path.basename(b)}")
    print("still to do by hand, from a directory outside the repository (this tool runs no docker command of its own):\n"
          f"  docker compose -p flh-invite-{a.name} down\n  docker image rm flh-invite-{a.name}:local\n"
          "  remove the host name from the tunnel and nginx configuration\n"
          f"to delete the data for good (and every copy you made elsewhere): flh_invite.py purge {a.name}")
    return 0


def cmd_recover(root, a):
    check_name(a.name)
    copies = removed_copies(root, a.name)
    inst = os.path.join(root, a.name)
    if os.path.lexists(inst):
        raise Refused(f"instance {a.name} exists; nothing to recover")
    if len(copies) != 1 or os.path.islink(copies[0]):
        raise Refused(f"recover needs exactly one removed copy of {a.name}, found {len(copies)}")
    with locked(root):
        os.rename(copies[0], inst)
    print(f"recovered {a.name} to {inst}; start it with: flh_invite.py up {a.name}")
    return 0


def cmd_purge(root, a):
    check_name(a.name)
    if os.path.lexists(os.path.join(root, a.name)):
        raise Refused(f"instance {a.name} is still active; remove it first")
    copies = removed_copies(root, a.name)
    if not copies:
        raise Refused(f"no removed copy of {a.name} under {root}/removed")
    if any(os.path.islink(c) for c in copies):
        raise Refused("a removed copy is a symbolic link; refused")
    print("purge DELETES, with no way back, these directories (database, backups, restore leftovers, password):")
    for c in copies:
        print(f"  {c}")
    confirm([(f"Type the instance name ({a.name}) to continue:", a.name), ("Type delete to confirm:", "delete")])
    with locked(root):
        for c in copies:
            shutil.rmtree(c)  # does not follow symbolic links
    print(f"deleted {len(copies)} directory(ies) of {a.name} at "
          f"{datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}.\n"
          "NOT deleted here: copies outside this directory (off-machine backups, exports you made, snapshots of the disk).\n"
          "Delete those by hand within the promised 30 days (docs/INVITE.md, deletion checklist).")
    return 0


# ---- Retention (INV2-002) ----------------------------------------------------

STAMP = re.compile(r"(\d{8}T\d{6}Z)")


def stamp_time(text):
    m = STAMP.search(text)
    return datetime.datetime.strptime(m[1], "%Y%m%dT%H%M%SZ").replace(tzinfo=datetime.timezone.utc)


def prune_candidates(inst, keep, now):
    """(path, kind) of this instance's backups and restore leftovers older than keep; its newest complete
    backup is never one of them (a long run of failed backups must not delete the last good copy)."""
    out = []
    base = inst + "/data.backups"
    complete = sorted(n for n in os.listdir(base) if re.fullmatch(r"flh-\d{8}T\d{6}Z", n)) if os.path.isdir(base) else []
    if os.path.isdir(base):
        for n in sorted(os.listdir(base)):
            if re.fullmatch(r"flh-\d{8}T\d{6}Z(?:\.incomplete)?", n) and n != (complete[-1] if complete else None):
                if now - stamp_time(n) > keep:
                    out.append((os.path.join(base, n), "backup"))
    for n in sorted(os.listdir(inst)):
        if re.fullmatch(r"data\.(?:before-)?restore-\d{8}T\d{6}Z", n) and now - stamp_time(n) > keep:
            out.append((os.path.join(inst, n), "restore leftover"))
    return out, (stamp_time(complete[-1]) if complete else None)


def delete_tree(path, parent):
    """Delete one directory that must be a real directory directly inside parent."""
    if os.path.islink(path) or os.path.dirname(os.path.realpath(path)) != os.path.realpath(parent):
        raise Refused(f"{path} is not a plain directory of {parent}; refused")
    shutil.rmtree(path)


def cmd_prune(root, a):
    for flag, value in (("--keep-days", a.keep_days), ("--removed-days", a.removed_days),
                        ("--max-backup-age-days", a.max_backup_age_days)):
        if value < 1:
            raise Refused(f"{flag} must be at least 1 day")
    now = datetime.datetime.now(datetime.timezone.utc)
    keep, grace, stale = (datetime.timedelta(days=d) for d in (a.keep_days, a.removed_days, a.max_backup_age_days))
    removed_copies(root)  # refuses a linked removed/
    verb = "delete" if a.apply else "would delete"
    if not a.apply:
        print("prune: dry run, nothing is deleted (add --apply)")
    problems, n_backups, n_gone = [], 0, 0
    with locked(root):
        for name in active_names(root):
            try:
                inst, _, _ = load_instance(root, name)
                found, newest = prune_candidates(inst, keep, now)
                if os.path.exists(inst + "/data/app.db") and (newest is None or now - newest > stale):
                    problems.append(f"instance {name}: " + ("no backup yet" if newest is None else
                                    f"newest backup is from {newest:%Y-%m-%d}, older than {a.max_backup_age_days} days"))
                for path, kind in found:
                    print(f"{verb} {kind}: {path}")
                    if a.apply:
                        delete_tree(path, os.path.dirname(path))
                    n_backups += 1
            except (Refused, OSError) as e:
                problems.append(f"instance {name}: {e}")
        for copy in removed_copies(root):
            if now - stamp_time(os.path.basename(copy)) <= grace:
                continue
            gone_name = re.sub(r"-\d{8}T\d{6}Z(?:-\d+)?$", "", os.path.basename(copy))
            print(f"{verb} removed instance (requested more than {a.removed_days} days ago): {copy}")
            try:
                if a.apply:
                    delete_tree(copy, os.path.join(root, "removed"))
                    print(f"  deleted at {now:%Y-%m-%dT%H:%M:%SZ}. Still by hand (this tool runs no docker command): "
                          f"docker compose -p flh-invite-{gone_name} down; docker image rm flh-invite-{gone_name}:local; "
                          "the host name in nginx, the tunnel and DNS; off-machine copies (docs/INVITE.md, deletion checklist)")
                n_gone += 1
            except (Refused, OSError) as e:
                problems.append(f"{copy}: {e}")
    print(f"prune: {n_backups} backup(s)/leftover(s) and {n_gone} removed instance(s) " + ("deleted" if a.apply else "would be deleted"))
    for p in problems:
        print(f"flh-invite: {p}", file=sys.stderr)
    return 1 if problems else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=None, help="instance root (default $FLH_INVITE_ROOT or ~/flh-invite)")
    sub = ap.add_subparsers(dest="command", required=True)
    new = sub.add_parser("new")
    new.add_argument("name")
    new.add_argument("--host")
    new.add_argument("--base-domain", default=DEFAULT_BASE_DOMAIN)
    new.add_argument("--trusted-proxies", default=None, help="replace the default (the network's gateway /32)")
    new.add_argument("--subnet-pool", default=DEFAULT_SUBNET_POOL)
    new.add_argument("--port-range", default=DEFAULT_PORTS)
    sub.add_parser("list")
    backup = sub.add_parser("backup")
    backup.add_argument("name", nargs="?", help="an instance name")
    backup.add_argument("--all", action="store_true", help="every instance that has a database")
    backup.add_argument("--allow-ai", action="store_true", help=argparse.SUPPRESS)  # shared handler; backup never starts a service anew
    prune = sub.add_parser("prune", help="delete backups older than --keep-days and removed instances older than --removed-days")
    prune.add_argument("--apply", action="store_true", help="really delete (the default only lists)")
    prune.add_argument("--keep-days", type=int, default=14)
    prune.add_argument("--removed-days", type=int, default=2)
    prune.add_argument("--max-backup-age-days", type=int, default=10, help="exit 1 when an instance's newest backup is older")
    for c in ("check", "up", "upgrade", "stop", "logs"):
        p = sub.add_parser(c)
        p.add_argument("name", help="an instance name, or all")
        p.add_argument("--allow-ai", action="store_true")
    restore = sub.add_parser("restore")
    restore.add_argument("name")
    restore.add_argument("backup")
    restore.add_argument("--allow-ai", action="store_true")
    for c in ("remove", "recover", "purge"):
        sub.add_parser(c).add_argument("name")
    a = ap.parse_args(argv)
    if a.command == "backup":
        if a.all == bool(a.name):
            ap.error("backup needs exactly one of NAME or --all")
        a.name = "all" if a.all else a.name
    handlers = {"new": cmd_new, "list": cmd_list, "restore": cmd_restore, "remove": cmd_remove, "prune": cmd_prune,
                "recover": cmd_recover, "purge": cmd_purge}
    try:
        root = resolve_root(a.root or os.environ.get("FLH_INVITE_ROOT") or os.path.expanduser("~/flh-invite"))
        if a.command not in ("new", "list") and not os.path.isfile(os.path.join(root, MARKER)):
            raise Refused(f"no instance under {root}")
        return handlers.get(a.command, cmd_operate)(root, a)
    except Refused as e:
        print(f"flh-invite: refused: {e}", file=sys.stderr)
        return 2
    except (Failed, OSError) as e:
        print(f"flh-invite: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
