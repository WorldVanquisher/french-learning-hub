#!/bin/bash
# FLH-094 private daily use: run the existing Compose release with ONE owner
# settings file, every time. See docs/DAILY_USE.md.
#
#   bash scripts/daily/flh-daily.sh check | up | stop | start | restart | status | logs
#     (up first builds the image, stopping nothing if that fails; then it takes a
#      verified backup when the database lacks migrations this checkout ships:
#      the new server would apply them on start; R6-REL-033, UWA-001)
#   bash scripts/daily/flh-daily.sh backup
#   bash scripts/daily/flh-daily.sh restore BACKUP_DIR
#   bash scripts/daily/flh-daily.sh listening-pull [--scheduled]
#   bash scripts/daily/flh-daily.sh listening-status
#
# Settings file: $FLH_DAILY_ENV, default ~/.config/flh/daily.env (template:
# scripts/daily/daily.env.example). It must be outside the repository, owned by
# you and not readable by others. Every command passes it to
# `docker compose --env-file` and drops inherited shell variables that compose.yaml
# interpolates, so neither a stray shell export nor a forgotten file can silently
# fall back to the rule-based analyzer, disabled extraction or another database.
# This is the same configuration the release already uses (compose.yaml), not a
# second one. Values are never printed: checks report only set/empty and
# non-secret choices.
#
# Nothing here calls a provider, except listening-pull: it runs the Daily
# Listening pull inside the running container (/app/listening-pull), the same
# operation as the workbench's "Pull now" button. A systemd timer may run it
# (scripts/daily/systemd/); this script never installs or enables one.
#
# Isolated rehearsal mode (v1.0 release rehearsal; never needed for daily use):
# set BOTH FLH_COMPOSE_PROJECT (a project name other than french-learning-hub)
# and FLH_COMPOSE_OVERRIDE (a Compose file layered over compose.yaml that gives
# the app another image name). Every command then runs
# `docker compose -p <project> -f compose.yaml -f <override> --env-file ...`.
# The resolved configuration must use that project and must not use a
# french-learning-hub image, so a rehearsal can never rebuild, restart or
# restore the daily instance. With neither set, nothing changes.
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd -P)
SELF="$REPO/scripts/daily/flh-daily.sh"
ENV_FILE=${FLH_DAILY_ENV:-$HOME/.config/flh/daily.env}
die() { echo "flh-daily: $*" >&2; exit 2; }

usage() {
  echo "usage: flh-daily.sh check|up|stop|start|restart|status|logs|backup|restore BACKUP_DIR|listening-pull [--scheduled]|listening-status" >&2
  exit 2
}
CMD=${1:-}
[ -n "$CMD" ] || usage

# ---- Settings file: present, private, outside the repository. ----
[ -f "$ENV_FILE" ] || die "settings file not found: $ENV_FILE (copy scripts/daily/daily.env.example there, chmod 600, then edit it; or set FLH_DAILY_ENV)"
ENV_FILE=$(realpath "$ENV_FILE")
case "$ENV_FILE/" in "$REPO"/*) die "the settings file must be outside the repository: $ENV_FILE" ;; esac
[ "$(stat -c %u "$ENV_FILE")" = "$(id -u)" ] || die "the settings file must be owned by you: $ENV_FILE"
perm=$(stat -c %a "$ENV_FILE")
[ $((8#$perm & 077)) -eq 0 ] || die "the settings file is readable by others (mode $perm); run: chmod 600 $ENV_FILE"
command -v docker > /dev/null || die "missing prerequisite: docker"
command -v python3 > /dev/null || die "missing prerequisite: python3"

# Every variable compose.yaml interpolates, plus Compose's own selectors, is
# removed from the inherited environment, so the settings file is the only source.
DAILY_PROJECT=french-learning-hub
ISOLATED=${FLH_COMPOSE_PROJECT:-}
OVERRIDE=${FLH_COMPOSE_OVERRIDE:-}
PROJECT_ARGS=()
COMPOSE_FILES=("$REPO/compose.yaml")
if [ -n "$ISOLATED" ] || [ -n "$OVERRIDE" ]; then
  [ -n "$ISOLATED" ] && [ -n "$OVERRIDE" ] || die "isolated mode needs both FLH_COMPOSE_PROJECT and FLH_COMPOSE_OVERRIDE"
  [[ "$ISOLATED" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "FLH_COMPOSE_PROJECT must be a Compose project name (lowercase letters, digits, - and _)"
  [ "$ISOLATED" != "$DAILY_PROJECT" ] || die "FLH_COMPOSE_PROJECT must not be the daily project ($DAILY_PROJECT)"
  [ -f "$OVERRIDE" ] || die "FLH_COMPOSE_OVERRIDE not found: $OVERRIDE"
  OVERRIDE=$(realpath "$OVERRIDE")
  COMPOSE_FILES+=("$OVERRIDE")
  PROJECT_ARGS=(-p "$ISOLATED" -f "$REPO/compose.yaml" -f "$OVERRIDE")
fi
# Sign-in (R6-REL-053): FLH_AUTH_MODE=session in the settings file also layers
# compose.auth.yaml (the read-only mount of FLH_AUTH_SECRETS_DIR). Its variables
# are dropped from the inherited environment like compose.yaml's.
AUTH_FILE="$REPO/compose.auth.yaml"
DICT_FILE="$REPO/scripts/daily/compose.dictionary.yaml"
LICENCE_FILE="$REPO/scripts/daily/compose.dictionary-licence.yaml"
mapfile -t COMPOSE_VARS < <(cat "${COMPOSE_FILES[@]}" "$AUTH_FILE" "$DICT_FILE" "$LICENCE_FILE" | grep -oE '\$\{[A-Za-z_][A-Za-z0-9_]*' | cut -c3- | sort -u)
UNSET=()
for v in "${COMPOSE_VARS[@]}" COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROFILES; do UNSET+=(-u "$v"); done
# LICENCE_ENV: FLH_DICTIONARY_LICENCE, set by this script only (below), never inherited.
LICENCE_ENV=()
compose() { (cd "$REPO" && env "${UNSET[@]}" "${LICENCE_ENV[@]}" docker compose "${PROJECT_ARGS[@]}" --env-file "$ENV_FILE" "$@"); }
auth_mode=$(compose config --environment 2> /dev/null | sed -n 's/^FLH_AUTH_MODE=//p' | tail -n 1) || auth_mode=
if [ "$auth_mode" = session ]; then
  [ ${#PROJECT_ARGS[@]} -gt 0 ] || PROJECT_ARGS=(-f "$REPO/compose.yaml")
  PROJECT_ARGS+=(-f "$AUTH_FILE")
fi
# Local dictionary (docs/DICTIONARY.md): FLH_DICTIONARY_FILE in the settings file
# (a file on this machine) also layers compose.dictionary.yaml, the read-only
# mount of that one file. Not set: nothing is mounted and nothing is read.
dict_file=$(compose config --environment 2> /dev/null | sed -n 's/^FLH_DICTIONARY_FILE=//p' | tail -n 1) || dict_file=
if [ -n "$dict_file" ]; then
  [ ${#PROJECT_ARGS[@]} -gt 0 ] || PROJECT_ARGS=(-f "$REPO/compose.yaml")
  PROJECT_ARGS+=(-f "$DICT_FILE")
fi
# Source and licence line (docs/DICTIONARY.md): the server reads LICENCE.txt next
# to the dictionary file. When one sits next to FLH_DICTIONARY_FILE on this
# machine and FLH_UID can read it, compose.dictionary-licence.yaml mounts that one
# file, read-only, next to the dictionary in the container (FLH_DICTIONARY_LICENCE
# is its path). No such file: nothing more is mounted. One FLH_UID cannot read:
# it is not mounted either (Docker would start, the server could not read it),
# and a note says so; the panel then shows its "your own file" line.
if [ -n "$dict_file" ] && [ -f "$(dirname "$dict_file")/LICENCE.txt" ]; then
  licence="$(dirname "$dict_file")/LICENCE.txt"
  ids_env=$(compose config --environment 2> /dev/null) || ids_env=
  lic_uid=$(sed -n 's/^FLH_UID=//p' <<< "$ids_env" | tail -n 1); lic_uid=${lic_uid:-1000}
  lic_gid=$(sed -n 's/^FLH_GID=//p' <<< "$ids_env" | tail -n 1); lic_gid=${lic_gid:-1000}
  read -r lic_owner lic_group lic_mode < <(stat -L -c '%u %g %a' "$licence")
  if [ "$lic_uid" = 0 ]; then lic_bit=0
  elif [ "$lic_uid" = "$lic_owner" ]; then lic_bit=$((8#400))
  elif [ "$lic_gid" = "$lic_group" ]; then lic_bit=$((8#40))
  else lic_bit=$((8#4)); fi
  if [ "$lic_bit" = 0 ] || [ $((8#$lic_mode & lic_bit)) -ne 0 ]; then
    LICENCE_ENV=("FLH_DICTIONARY_LICENCE=$licence")
    PROJECT_ARGS+=(-f "$LICENCE_FILE")
  else
    echo "flh-daily: note: $licence cannot be read by FLH_UID $lic_uid, so it is not mounted; the lookup panel shows the fallback source and licence line" >&2
  fi
fi

# validate checks the configuration Compose will actually run, reading the
# resolved config and interpolation environment through a pipe (never a file,
# never printed). On success it prints a value-free summary and the data path.
VALIDATE_PY='
import json, os, stat, sys
repo, uid, mode, isolated = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
cfg_raw, env_raw = sys.stdin.read().split("\n=====FLH094=====\n", 1)
cfg = json.loads(cfg_raw)
app = cfg["services"]["app"]
envr = app.get("environment") or {}
given = set()
for line in env_raw.splitlines():
    key = line.split("=", 1)[0]
    if key: given.add(key)
problems = []
image = app.get("image") or ""
if isolated:
    project = cfg.get("name")
    if project != isolated:
        problems.append(f"isolated mode: the resolved project is {project!r}, not {isolated!r}")
    if not image or image.split(":")[0] == "french-learning-hub":
        problems.append("isolated mode: the override must give the app an image name other than french-learning-hub")
for key in ("AI_PROVIDER", "EXTRACTOR_PROVIDER"):
    if key not in given:
        problems.append(f"{key} must be stated explicitly in the settings file (no implicit default)")
ai, ex = envr.get("AI_PROVIDER", ""), envr.get("EXTRACTOR_PROVIDER", "")
if ai not in ("anthropic", "openai", "rule-based"): problems.append("AI_PROVIDER must be anthropic, openai or rule-based")
if ex not in ("anthropic", "openai", "disabled"): problems.append("EXTRACTOR_PROVIDER must be anthropic, openai or disabled")
xc = envr.get("EXTRACTOR_CONTRACT", "") or "knowledge_extraction_v2"
if xc not in ("knowledge_extraction_v2", "knowledge_extraction_v3"): problems.append("EXTRACTOR_CONTRACT must be knowledge_extraction_v2 or knowledge_extraction_v3")
sg = envr.get("SUGGESTION_PROVIDER", "") or "disabled"
if sg not in ("anthropic", "openai", "disabled"): problems.append("SUGGESTION_PROVIDER must be anthropic, openai or disabled")
anthropic_used = "anthropic" in (ai, ex, sg)
if anthropic_used:
    if not envr.get("ANTHROPIC_API_KEY"): problems.append("ANTHROPIC_API_KEY must be set (the value is never shown)")
    if not envr.get("ANTHROPIC_MODEL"): problems.append("ANTHROPIC_MODEL must be set to the model you chose")
ls = envr.get("LISTENING_PROVIDER", "") or "disabled"
if ls not in ("openai", "disabled"): problems.append("LISTENING_PROVIDER must be openai or disabled")
rd = envr.get("READING_PROVIDER", "") or "disabled"
if rd not in ("anthropic", "openai", "disabled"): problems.append("READING_PROVIDER must be anthropic, openai or disabled")
wr = envr.get("WRITING_PROVIDER", "") or "disabled"
if wr not in ("anthropic", "openai", "disabled"): problems.append("WRITING_PROVIDER must be anthropic, openai or disabled")
if "anthropic" in (rd, wr) and not anthropic_used:
    anthropic_used = True
    if not envr.get("ANTHROPIC_API_KEY"): problems.append("ANTHROPIC_API_KEY must be set (the value is never shown)")
    if not envr.get("ANTHROPIC_MODEL"): problems.append("ANTHROPIC_MODEL must be set to the model you chose")
sp = envr.get("SPEAKING_PROVIDER", "") or "disabled"
if sp not in ("anthropic", "openai", "disabled"): problems.append("SPEAKING_PROVIDER must be anthropic, openai or disabled")
if sp == "anthropic" and not anthropic_used:
    anthropic_used = True
    if not envr.get("ANTHROPIC_API_KEY"): problems.append("ANTHROPIC_API_KEY must be set (the value is never shown)")
    if not envr.get("ANTHROPIC_MODEL"): problems.append("ANTHROPIC_MODEL must be set to the model you chose")
stt = envr.get("SPEAKING_TRANSCRIPTION_PROVIDER", "") or "disabled"
if stt not in ("openai", "local", "disabled"): problems.append("SPEAKING_TRANSCRIPTION_PROVIDER must be openai, local or disabled")
if stt == "openai" and not envr.get("SPEAKING_TRANSCRIPTION_MODEL"):
    problems.append("SPEAKING_TRANSCRIPTION_MODEL must be set to the transcription model you chose")
if stt == "local" and not envr.get("SPEAKING_TRANSCRIPTION_MODEL"):
    problems.append("SPEAKING_TRANSCRIPTION_MODEL must be set to the deployment_id of the local service (GET /manifest)")
if stt == "local" and not (envr.get("SPEAKING_TRANSCRIPTION_BASE_URL") or "").startswith(("http://", "https://")):
    problems.append("SPEAKING_TRANSCRIPTION_BASE_URL must be the http(s) URL of the local service as seen from the container")
text_model = "openai" in (ai, ex, sg, ls, rd, wr, sp)
real = text_model or stt == "openai"
if real:
    if not envr.get("OPENAI_API_KEY"): problems.append("OPENAI_API_KEY must be set (the value is never shown)")
    if text_model and not envr.get("OPENAI_MODEL"): problems.append("OPENAI_MODEL must be set to the model you chose")
def secs(key, default):
    v = envr.get(key) or ""
    try:
        n = int(v) if v else default
        return n if n > 0 else default
    except ValueError:
        return default
pt, wt = secs("OPENAI_TIMEOUT", 8), secs("HTTP_WRITE_TIMEOUT", 10)
if real and pt >= wt:
    problems.append(f"OPENAI_TIMEOUT ({pt}s) must be below HTTP_WRITE_TIMEOUT ({wt}s), or a stored result can look like a lost response")
at = secs("ANTHROPIC_TIMEOUT", 8)
if anthropic_used and at >= wt:
    problems.append(f"ANTHROPIC_TIMEOUT ({at}s) must be below HTTP_WRITE_TIMEOUT ({wt}s), or a stored result can look like a lost response")
st_ = secs("SPEAKING_TRANSCRIPTION_TIMEOUT", 60)
if stt == "local" and st_ >= wt:
    problems.append(f"SPEAKING_TRANSCRIPTION_TIMEOUT ({st_}s) must be below HTTP_WRITE_TIMEOUT ({wt}s), or a stored result can look like a lost response")
# Daily Listening: every part off unless stated; the server re-checks all of it.
src = envr.get("LISTENING_PLAYLIST_SOURCE", "") or "disabled"
auto = envr.get("LISTENING_AUTO_PREPARE", "") or "disabled"
notify = envr.get("LISTENING_NOTIFY", "") or "disabled"
tz = envr.get("LISTENING_TIMEZONE", "") or "UTC"
if src not in ("youtube", "disabled"): problems.append("LISTENING_PLAYLIST_SOURCE must be youtube or disabled")
if src == "youtube":
    if not envr.get("YOUTUBE_API_KEY"): problems.append("LISTENING_PLAYLIST_SOURCE=youtube needs YOUTUBE_API_KEY (the value is never shown)")
    if not envr.get("LISTENING_PLAYLIST_ID"): problems.append("LISTENING_PLAYLIST_SOURCE=youtube needs LISTENING_PLAYLIST_ID")
if auto not in ("daily", "disabled"): problems.append("LISTENING_AUTO_PREPARE must be daily or disabled")
if auto == "daily" and ls != "openai": problems.append("LISTENING_AUTO_PREPARE=daily needs LISTENING_PROVIDER=openai")
if notify not in ("telegram", "disabled"): problems.append("LISTENING_NOTIFY must be telegram or disabled")
if notify == "telegram":
    if auto != "daily": problems.append("LISTENING_NOTIFY=telegram needs LISTENING_AUTO_PREPARE=daily (only a lesson a pull prepared is announced)")
    if not envr.get("TELEGRAM_BOT_TOKEN"): problems.append("LISTENING_NOTIFY=telegram needs TELEGRAM_BOT_TOKEN (the value is never shown)")
    if not envr.get("TELEGRAM_CHAT_ID"): problems.append("LISTENING_NOTIFY=telegram needs TELEGRAM_CHAT_ID")
import re
if not re.fullmatch(r"[A-Za-z_]+(/[A-Za-z0-9_+-]+)*", tz) or tz == "Local":
    problems.append("LISTENING_TIMEZONE must be an IANA time zone name such as Europe/Paris")
# Sign-in (R6-REL-053; docs/RELEASE.md "Signing in"): the server re-checks all of it.
auth = envr.get("FLH_AUTH_MODE", "") or "off"
auth_keys = ("FLH_AUTH_PASSWORD_FILE", "FLH_AUTH_TOKEN_FILE", "FLH_AUTH_SESSION_TTL", "FLH_AUTH_COOKIE_SECURE", "FLH_AUTH_TRUSTED_PROXIES")
auth_token = False
if auth not in ("off", "session"): problems.append("FLH_AUTH_MODE must be off or session")
elif auth == "off":
    for key in auth_keys + ("FLH_AUTH_SECRETS_DIR",):
        if key in given and (envr.get(key) or key == "FLH_AUTH_SECRETS_DIR"):
            problems.append(f"{key} is set but FLH_AUTH_MODE is not session")
else:
    smounts = [v for v in app.get("volumes", []) if v.get("target") == "/run/flh-auth"]
    sdir = smounts[0]["source"] if smounts else ""
    auid = (app.get("user") or "1000:1000").split(":")[0]
    def private_file(key, required):
        p = envr.get(key) or ""
        if not p:
            if required: problems.append(f"FLH_AUTH_MODE=session needs {key}=/run/flh-auth/<file name>")
            return False
        if not p.startswith("/run/flh-auth/") or "/" in p[len("/run/flh-auth/"):] or p.endswith("/"):
            problems.append(f"{key} must be /run/flh-auth/<file name> (a path inside the container, in FLH_AUTH_SECRETS_DIR)")
            return False
        if not sdir: return False
        host = os.path.join(sdir, p[len("/run/flh-auth/"):])
        if not os.path.isfile(host):
            problems.append(f"{key}: no such file in FLH_AUTH_SECRETS_DIR")
            return False
        st = os.stat(host)
        if stat.S_IMODE(st.st_mode) & 0o077: problems.append(f"{key}: the file must be private (chmod 600)")
        if auid.isdigit() and st.st_uid != int(auid): problems.append(f"{key}: the file must be owned by FLH_UID {auid}")
        return True
    if not sdir or not os.path.isabs(sdir): problems.append("FLH_AUTH_MODE=session needs FLH_AUTH_SECRETS_DIR, an absolute path")
    elif not os.path.isdir(sdir): problems.append("FLH_AUTH_SECRETS_DIR does not exist or is not a directory")
    else:
        rs = os.path.realpath(sdir)
        if (rs + "/").startswith(repo.rstrip("/") + "/"): problems.append("FLH_AUTH_SECRETS_DIR must be outside the repository")
        st = os.stat(rs)
        if stat.S_IMODE(st.st_mode) & 0o077: problems.append("FLH_AUTH_SECRETS_DIR must be private (chmod 700)")
        if auid.isdigit() and st.st_uid != int(auid): problems.append(f"FLH_AUTH_SECRETS_DIR must be owned by FLH_UID {auid}")
    private_file("FLH_AUTH_PASSWORD_FILE", True)
    auth_token = private_file("FLH_AUTH_TOKEN_FILE", False)
# Local dictionary (docs/DICTIONARY.md): Docker refuses to create or start a container
# whose mounted file is missing, so say it here, before anything is stopped.
# status and listening-status only look (mode "status"): there it is a warning
# and the status is still given; every other command refuses.
dproblems = []
dmounts = [v for v in app.get("volumes", []) if v.get("target") == "/run/flh-dictionary/dictionary.jsonl"]
if dmounts:
    dsrc = dmounts[0]["source"]
    ids = ((app.get("user") or "1000:1000") + ":").split(":")
    if not os.path.isfile(dsrc):
        dproblems.append(f"FLH_DICTIONARY_FILE is not an existing file: {dsrc} (FLH could not start with it; correct the path, or remove the setting and run up)")
    else:
        st = os.stat(dsrc)
        bit = 0o400 if ids[0] == str(st.st_uid) else 0o040 if ids[1] == str(st.st_gid) else 0o004
        if ids[0] != "0" and not st.st_mode & bit: dproblems.append(f"FLH_DICTIONARY_FILE cannot be read by FLH_UID {ids[0]}: {dsrc}")
if mode == "status":
    for p in dproblems: print("flh-daily: warning: " + p, file=sys.stderr)
else:
    problems.extend(dproblems)
if "FLH_DATA_DIR" not in given:
    problems.append("FLH_DATA_DIR must be set in the settings file (the default ./data/release is not used for daily data)")
mounts = [v for v in app.get("volumes", []) if v.get("target") == "/data"]
data = mounts[0]["source"] if mounts else ""
if "FLH_DATA_DIR" in given:
    if not os.path.isabs(data): problems.append("FLH_DATA_DIR must be an absolute path")
    elif not os.path.isdir(data): problems.append(f"FLH_DATA_DIR does not exist or is not a directory: {data}")
    else:
        real_data = os.path.realpath(data)
        if (real_data + "/").startswith(repo.rstrip("/") + "/"):
            problems.append("FLH_DATA_DIR must be outside the repository")
        st = os.stat(real_data)
        if stat.S_IMODE(st.st_mode) & 0o077: problems.append(f"FLH_DATA_DIR must be private (chmod 700 {data})")
        user = (app.get("user") or "1000:1000").split(":")[0]
        if user.isdigit() and st.st_uid != int(user):
            problems.append(f"FLH_DATA_DIR must be owned by FLH_UID {user}")
        for marker in ("flh092-session", "flh092-session.seeding", "fixture.db", "seed.json"):
            if os.path.exists(os.path.join(real_data, marker)):
                problems.append(f"FLH_DATA_DIR looks like a disposable acceptance/fixture directory ({marker}); use a separate daily directory")
if problems:
    for p in problems: print("flh-daily: " + p, file=sys.stderr)
    sys.exit(3)
ports = app.get("ports") or [{}]
host_port = ports[0].get("published", "8080")
base = "custom" if envr.get("OPENAI_BASE_URL") else "default (public OpenAI API)"
if mode in ("summary", "status"):
    if isolated:
        print(f"project:    {isolated} (isolated rehearsal; image {image})")
    print(f"analysis:   {ai}" + (" — explicit requests call the provider and may be billed" if ai in ("openai", "anthropic") else " — local, no provider call"))
    print(f"extraction: {ex}" + (" — explicit requests call the provider and may be billed" if ex in ("openai", "anthropic") else " — off"))
    print(f"suggestions: {sg}" + (" — explicit requests call the provider and may be billed" if sg in ("openai", "anthropic") else " — off"))
    print(f"listening:  {ls}" + (" — explicit requests call the provider and may be billed" if ls == "openai" else " — off"))
    print(f"reading:    {rd}" + (" — explicit requests call the provider and may be billed" if rd in ("openai", "anthropic") else " — off (authored examples still work)"))
    print(f"writing:    {wr}" + (" — explicit feedback requests call the provider and may be billed" if wr in ("openai", "anthropic") else " — off (drafting and revising still work)"))
    print(f"speaking transcription: {stt}" + (" — each explicit click sends the audio of one take to the provider (never stored) and may be billed" if stt == "openai"
          else " — each explicit click sends the audio of one take to your local service (never stored, not billed)" if stt == "local" else " — off (type the transcript)"))
    print(f"speaking feedback: {sp}" + (" — explicit feedback requests call the provider and may be billed" if sp in ("openai", "anthropic") else " — off (recording and transcripts still work)"))
    if src == "disabled" and auto == "disabled":
        print("daily listening: off")
    else:
        print(f"daily pull: playlist {src}" + (" (LISTENING_PLAYLIST_ID set · YOUTUBE_API_KEY set) — reads official metadata only, when you press Pull now or run listening-pull" if src == "youtube" else ""))
        print(f"daily preparation: {auto}" + (f" — at most 1 lesson per day ({tz}); a pull calls the provider and may be billed" if auto == "daily" else " — off"))
        print(f"daily notify: {notify}" + (" (TELEGRAM_BOT_TOKEN set · TELEGRAM_CHAT_ID set) — only for a lesson a pull prepared" if notify == "telegram" else " — off"))
        budget = (pt if auto == "daily" else 0) + (secs("TELEGRAM_TIMEOUT", 10) if notify == "telegram" else 0)
        if src == "youtube":
            pages = -(-max(1, min(200, secs("LISTENING_PLAYLIST_MAX_ITEMS", 50))) // 50)
            budget += pages * secs("YOUTUBE_TIMEOUT", 10)
        if budget >= wt:
            print(f"note:       a Pull now can take up to {budget}s, beyond HTTP_WRITE_TIMEOUT ({wt}s); the workbench then checks the stored run by its key")
    if anthropic_used:
        abase = "custom" if envr.get("ANTHROPIC_BASE_URL") else "default (public Anthropic API)"
        ws = "set" if envr.get("ANTHROPIC_WORKSPACE_ID") else "not set"
        print(f"ANTHROPIC_MODEL: set · ANTHROPIC_API_KEY: set · ANTHROPIC_WORKSPACE_ID: {ws} · ANTHROPIC_BASE_URL: {abase} · timeouts: provider {at}s < write {wt}s")
    if real:
        print(f"OPENAI_MODEL: set · OPENAI_API_KEY: set · OPENAI_BASE_URL: {base} · timeouts: provider {pt}s < write {wt}s")
    print(f"database:   {data}/app.db")
    print(f"browser:    http://127.0.0.1:{host_port}/  (loopback only)")
    print("dictionary: " + ("on" if dmounts else "off"))
    if dmounts:
        lmounts = [v for v in app.get("volumes", []) if v.get("target") == "/run/flh-dictionary/LICENCE.txt"]
        print("dictionary licence: " + ("LICENCE.txt mounted next to it (the lookup panel names its source and licence)" if lmounts
              else "none mounted (the lookup panel shows its fallback source and licence line)"))
    if auth == "session":
        proxies = "set" if envr.get("FLH_AUTH_TRUSTED_PROXIES") else "none"
        token = "set" if auth_token else "not set"
        print(f"sign-in:    session — password file set · command-line token: {token} · trusted proxies: {proxies}; sessions end when the service restarts")
    else:
        print("sign-in:    off — anyone who can reach the port can use the workbench")
else:
    print(data if mode == "data" else host_port)
'
validate() {
  local mode=$1 cfg envs
  cfg=$(compose config --format json) || die "docker compose could not read the configuration (see the message above)"
  envs=$(compose config --environment) || die "docker compose could not read the settings file"
  printf '%s\n=====FLH094=====\n%s' "$cfg" "$envs" | python3 -I -c "$VALIDATE_PY" "$REPO" "$(id -u)" "$mode" "$ISOLATED" \
    || die "configuration refused; nothing was started or changed"
}

running() { [ -n "$(compose ps --status running -q app 2> /dev/null)" ]; }

# A container keeps the mounts it was created with. If the dictionary file or its
# LICENCE.txt was moved or removed since, Docker cannot start that container
# again, so start, restart and backup refuse before they stop anything.
mounts_present() {
  local id dest src
  id=$(compose ps -aq app 2> /dev/null | head -n 1) || return 0
  [ -n "$id" ] || return 0
  while read -r dest src; do
    case "$dest" in
      /run/flh-dictionary/*) [ -f "$src" ] || die "the service was created with $src, which is no longer there, so it could not start again; nothing was stopped. Run up once (it recreates the service with today's files), or put the file back" ;;
    esac
  done < <(docker inspect --format '{{range .Mounts}}{{println .Destination .Source}}{{end}}' "$id" 2> /dev/null)
}

wait_healthy() {
  local id state
  id=$(compose ps -q app)
  for _ in $(seq 60); do
    state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2> /dev/null || echo unknown)
    [ "$state" = healthy ] && return 0
    sleep 1
  done
  echo "flh-daily: the service did not become healthy within 60 s (state: $state). See: bash scripts/daily/flh-daily.sh logs" >&2
  return 1
}

copy_db() { # copy_db FROM_DIR TO_DIR: app.db and present WAL/SHM sidecars only
  cp -a "$1/app.db" "$2/app.db"
  for suffix in -wal -shm; do
    if [ -e "$1/app.db$suffix" ]; then cp -a "$1/app.db$suffix" "$2/"; fi
  done
}
integrity_ok() { [ "$(sqlite3 -readonly "$1/app.db" 'PRAGMA integrity_check;')" = ok ]; }

# R6-REL-033: the server applies pending migrations when it opens the database,
# so `up` of a newer version would migrate the daily database before any backup
# (DAILY_USE.md section 6 asks for one first). When app.db exists and its ledger
# lacks migrations this checkout ships, take the normal verified backup after the
# image is built (UWA-001) and BEFORE starting; if it fails, nothing is upgraded. A first start (no
# app.db) and an up-to-date ledger need no backup.
pending_migrations() { # pending_migrations ACTIVE_DIR: names this checkout ships that the ledger lacks
  local applied
  applied=$(sqlite3 -readonly "$1/app.db" "SELECT name FROM schema_migrations ORDER BY name;" 2> /dev/null) || return 1
  comm -23 <(cd "$REPO/migrations" && ls -1 -- *.sql | LC_ALL=C sort) <(printf '%s\n' "$applied" | sed '/^$/d' | LC_ALL=C sort)
}
# FLHX-OPS-005: a ledger name this checkout does not ship means a newer version
# migrated the database (a rollback onto newer data). Say so once; nothing else
# changes, and a failure here never stops `up`. Names are database content, so
# only printable ASCII is shown.
unknown_migrations() { # unknown_migrations ACTIVE_DIR: names the ledger holds that this checkout does not ship
  local applied
  applied=$(sqlite3 -readonly "$1/app.db" "SELECT name FROM schema_migrations;" 2> /dev/null) || return 1
  LC_ALL=C comm -13 <(cd "$REPO/migrations" && ls -1 -- *.sql | LC_ALL=C sort) <(printf '%s\n' "$applied" | sed '/^$/d' | LC_ALL=C sort)
}
note_newer_database() { # note_newer_database ACTIVE_DIR
  local unknown
  unknown=$(unknown_migrations "$1" | LC_ALL=C tr -cd '[:print:]\n') || return 0
  [ -n "$unknown" ] || return 0
  echo "flh-daily: note: $1/app.db records $(wc -l <<< "$unknown") migration(s) this checkout does not ship ($(paste -s -d ' ' <<< "$unknown")): a newer version migrated it; do not run an older version on it (see docs/RELEASE.md, rollback: \"Upgrades and migration rollback limits\")" >&2
}
# R6-WB-005: record the verified pre-upgrade backup for the server's migration
# gate (R6-WB-003, docs/plans/R6-WB-MIGRATION-GATE.md). The server migrates a
# database with learner data only when DATA/app.db.migrate-backup.json
# (flh-migrate-backup-marker/v1) names files byte-equal to the live ones, or
# with FLH_MIGRATE=apply. Written only after `backup` verified the copy, and
# only when the live files still equal the copy; otherwise the server refuses
# and says what to run. Never deletes an older marker (a newer one replaces it).
write_migrate_marker() { # write_migrate_marker ACTIVE_DIR BACKUP_DIR
  local active=$1 backup=$2 db wal="" count last tmp
  db=$(awk '$2 == "app.db" {print $1}' "$backup/SHA256SUMS")
  [ -n "$db" ] && [ "$(sha256sum < "$active/app.db" | cut -d' ' -f1)" = "$db" ] || return 1
  if [ -s "$active/app.db-wal" ]; then
    wal=$(awk '$2 == "app.db-wal" {print $1}' "$backup/SHA256SUMS")
    [ -n "$wal" ] && [ "$(sha256sum < "$active/app.db-wal" | cut -d' ' -f1)" = "$wal" ] || return 1
  fi
  count=$(sqlite3 -readonly "$backup/app.db" 'SELECT COUNT(*) FROM schema_migrations;') || return 1
  last=$(sqlite3 -readonly "$backup/app.db" 'SELECT MAX(name) FROM schema_migrations;') || return 1
  tmp=$(mktemp "$active/.migrate-backup-XXXXXX") || return 1
  {
    printf '{\n "format": "flh-migrate-backup-marker/v1",\n "db": "app.db",\n "backup": "%s",\n' "$(basename "$backup")"
    printf ' "created_at": "%s",\n "ledger_count": %s,\n "ledger_last": "%s",\n "integrity": "ok",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$count" "$last"
    if [ -n "$wal" ]; then
      printf ' "files": {"app.db": "%s", "app.db-wal": "%s"}\n}\n' "$db" "$wal"
    else
      printf ' "files": {"app.db": "%s"}\n}\n' "$db"
    fi
  } > "$tmp" && chmod 600 "$tmp" && mv "$tmp" "$active/app.db.migrate-backup.json"
}
preupgrade_backup() {
  local active pending
  active=$(validate data)
  [ -f "$active/app.db" ] || return 0
  command -v sqlite3 > /dev/null || die "missing prerequisite: sqlite3 (needed to check $active/app.db for pending migrations before an upgrade)"
  if ! pending=$(pending_migrations "$active"); then
    echo "flh-daily: note: $active/app.db has no readable migration ledger; no pre-upgrade backup was taken" >&2
    return 0
  fi
  note_newer_database "$active"
  [ -n "$pending" ] || return 0
  echo "flh-daily: this version applies $(wc -l <<< "$pending") pending migration(s) to $active/app.db when it starts: $(tr '\n' ' ' <<< "$pending")"
  echo "flh-daily: taking a verified backup before the upgrade (DAILY_USE.md section 6)"
  # R6-REL-059 (workbooks' R6-WB-005 note): stop the old service first and leave it stopped, so
  # nothing writes between the verified copy and the new server's start; a write there would make
  # the migration-gate marker stale. `up` starts the new image right after.
  if running; then
    echo "flh-daily: stopping the running service for the upgrade; up starts the new version after the backup"
    compose stop
  fi
  bash "$SELF" backup || die "pre-upgrade backup FAILED; nothing was started or migrated (only the new image was built). Fix the cause, then run up again"
  local latest
  latest=$(ls -1d "$active.backups"/flh-*Z 2> /dev/null | LC_ALL=C sort | tail -n 1)
  if [ -n "$latest" ] && write_migrate_marker "$active" "$latest"; then
    echo "flh-daily: recorded backup $(basename "$latest") for the server's migration gate"
  else
    echo "flh-daily: note: could not record the backup for the migration gate (the data changed after the copy?); the server will refuse to migrate and say what to run" >&2
  fi
}

case "$CMD" in
  check)
    validate summary
    ;;
  up)
    validate summary
    # UWA-001: build first. A failed build stops here, before the pre-upgrade backup
    # stops the old service, so the running version stays up and nothing changes.
    compose build app || die "the build failed; nothing was stopped or changed. Fix the cause, then run up again"
    preupgrade_backup
    # UWA-002: an up that was cut off halfway can leave an app container in state
    # "created"; while it is there, up starts nothing. Remove only that one.
    compose ps -a --status created -q app | xargs -r docker rm > /dev/null \
      || die "could not remove the app container an interrupted up left in state created (see the message above); the new version was not started (if a pre-upgrade backup was taken, the old service is stopped). Fix the cause, then run up again"
    compose up -d --build || die "the build or start failed; if a pre-upgrade backup was taken, the old service is stopped and its data is unchanged. Fix the cause, then run up again"
    wait_healthy
    port=$(validate port)
    echo "flh-daily: ready at http://127.0.0.1:$port/ — from another machine: ssh -N -L $port:127.0.0.1:$port <NAS_SSH_HOST>"
    ;;
  stop) compose stop ;;
  start) validate summary > /dev/null; mounts_present; compose start; wait_healthy ;;
  restart) validate summary > /dev/null; mounts_present; compose restart; wait_healthy ;;
  status) validate status; compose ps ;;
  logs) shift; compose logs "$@" app ;;
  backup)
    command -v sqlite3 > /dev/null || die "missing prerequisite: sqlite3"
    command -v sha256sum > /dev/null || die "missing prerequisite: sha256sum"
    active=$(validate data)
    [ -f "$active/app.db" ] || die "no database yet at $active/app.db"
    umask 077
    backups="$active.backups"
    backup="$backups/flh-$(date -u +%Y%m%dT%H%M%SZ)"
    was_running=0
    if running; then was_running=1; mounts_present; fi
    # A failure between the stop and a verified copy (for example a full disk
    # during the copy) leaves the service stopped, as documented (DAILY_USE.md
    # section 6), but never silently and never with a copy that looks
    # complete. It says so, names the command to start again, and renames the
    # copy this run created to .incomplete (restore refuses it anyway: no
    # SHA256SUMS). A failed integrity check keeps its own message (below).
    backup_state=copying
    backup_created=0
    backup_failed() {
      local rc=$?
      [ "$backup_state" = copying ] || return 0
      echo "flh-daily: backup FAILED (exit $rc) before a verified copy existed (for example a full disk); no backup was written" >&2
      # Only a directory this run created; never an earlier backup of the same name.
      if [ "$backup_created" = 1 ] && mv "$backup" "$backup.incomplete" 2> /dev/null; then
        echo "flh-daily: the partial copy is kept at $backup.incomplete for inspection; restore refuses it, delete it to free space" >&2
      fi
      if [ "$was_running" = 1 ]; then
        echo "flh-daily: the service is stopped (it was running before the backup). Fix the cause (free space), then run: bash scripts/daily/flh-daily.sh start" >&2
      fi
    }
    trap backup_failed EXIT
    compose stop
    mkdir -p "$backups"
    chmod 700 "$backups"
    mkdir -m 700 "$backup"
    backup_created=1
    copy_db "$active" "$backup"
    backup_state=checking
    integrity_ok "$backup" || die "backup integrity check failed; the service is left stopped. Inspect $backup"
    backup_state=copying
    (cd "$backup" && sha256sum app.db* > SHA256SUMS)
    backup_state=done
    trap - EXIT
    echo "flh-daily: backup written to $backup (copy it off this machine too)"
    if [ "$was_running" = 1 ]; then compose start; wait_healthy; fi
    ;;
  restore)
    backup=${2:-}
    [ -n "$backup" ] || usage
    command -v sqlite3 > /dev/null || die "missing prerequisite: sqlite3"
    command -v sha256sum > /dev/null || die "missing prerequisite: sha256sum"
    backup=$(realpath "$backup")
    [ -f "$backup/app.db" ] && [ -f "$backup/SHA256SUMS" ] || die "not a backup made by this script: $backup"
    active=$(validate data)
    umask 077
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    stage="$active.restore-$stamp"
    old="$active.before-restore-$stamp"
    [ ! -e "$stage" ] && [ ! -e "$old" ] || die "restore staging paths already exist"
    owner=$(stat -c %u:%g "$active") # validated: owned by FLH_UID
    # Everything that can fail because of the backup or the destination (checksums,
    # free space, a read-only or full filesystem, the copy, its integrity) runs
    # BEFORE the service is stopped, so a refused or failed restore never takes the
    # running service down. Only the swap itself needs the stop.
    (cd "$backup" && sha256sum --quiet -c SHA256SUMS) || die "backup checksums do not match; nothing was changed (the service was not stopped)"
    need=$(stat -c %s "$backup"/app.db* | awk '{s += $1} END {print s + 0}')
    avail=$(df -P -B1 "$(dirname "$active")" | awk 'NR==2 {print $4}')
    [ -n "$avail" ] && [ "$avail" -gt "$need" ] \
      || die "not enough free space beside $active for the restored copy (needs $need bytes, ${avail:-unknown} free); nothing was changed (the service was not stopped)"
    restore_state=preparing
    stage_created=0
    restore_failed() {
      local rc=$?
      case "$restore_state" in
        preparing)
          # Only the staging directory this run created; never the active data.
          if [ "$stage_created" = 1 ]; then rm -rf -- "$stage"; fi
          echo "flh-daily: restore FAILED (exit $rc) while preparing the copy (for example a full disk or a read-only destination); nothing was changed and the service was not stopped. Fix the cause, then run restore again" >&2 ;;
        stopped)
          echo "flh-daily: restore FAILED (exit $rc) after the service was stopped; the active data is unchanged at $active. Start it again with: bash scripts/daily/flh-daily.sh start" >&2 ;;
      esac
    }
    trap restore_failed EXIT
    mkdir -m 700 "$stage"
    stage_created=1
    copy_db "$backup" "$stage"
    restore_state=checking
    integrity_ok "$stage" || die "restored copy failed the integrity check; nothing was changed and the service was not stopped. Inspect $stage"
    restore_state=stopped
    compose stop
    mv "$active" "$old"
    mv "$stage" "$active" || { mv "$old" "$active"; die "could not move the restored copy into place; the original was put back"; }
    restore_state=done
    trap - EXIT
    echo "flh-daily: restored $backup into $active; the previous data is kept at $old"
    # /readyz cannot tell that the service may not write the restored files (a
    # read-only or foreign-owned backup restores that way): check before starting.
    python3 -I "$REPO/scripts/release/restore_write_check.py" --uid "${owner%:*}" --gid "${owner#*:}" "$active" \
      || die "the service could not write the restored database, so it was not started. Make $active and its app.db files writable by uid ${owner%:*} (for example chmod 600 and chown), check again with: python3 -I $REPO/scripts/release/restore_write_check.py --uid ${owner%:*} --gid ${owner#*:} $active, then run: flh-daily.sh start"
    compose up -d --force-recreate
    wait_healthy
    ;;
  listening-pull)
    trigger=manual
    case "${2:-}" in
      "") ;;
      --scheduled) trigger=scheduled ;;
      *) usage ;;
    esac
    validate summary > /dev/null
    running || die "the service is not running; start it with: bash scripts/daily/flh-daily.sh up"
    # Exit status is the command's: 0 ok, 3 a step needs attention, 4 another
    # pull is running, 5 not configured, 1 error.
    compose exec -T app /app/listening-pull -trigger "$trigger"
    ;;
  listening-status)
    validate status > /dev/null
    running || die "the service is not running; start it with: bash scripts/daily/flh-daily.sh up"
    compose exec -T app /app/listening-pull status
    ;;
  *) usage ;;
esac
