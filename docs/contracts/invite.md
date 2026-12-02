# Invite-only instances

Contract for `scripts/invite/`, `docs/INVITE.md` and `docs/invite/`.
The rules in `AGENTS.md` apply as well.

## Invite instances (one private instance per invited person)

- `scripts/invite/flh_invite.py` is the only writer of an instance root. It runs Docker only through
  `scripts/daily/flh-daily.sh` in isolated mode (project and image `flh-invite-NAME`), and refuses any
  root or instance that overlaps the daily data directory, `~/.config/flh` or the daily project, before
  any call. Keep those refusals tested.
- A new instance has sign-in on, a Secure cookie, every provider off and no key. Its password is only in
  `auth/password` (0600) and is never printed or logged. `up`, `upgrade` and `restore` refuse sign-in
  off, a changed public host and, without `--allow-ai`, any provider or key. They refuse any
  `SPEAKING_TRANSCRIPTION_PROVIDER` other than `disabled` or `openai` with or without the flag: a local
  transcription service is the operator's own and takes no invited person's recording.
- `up`, `upgrade` and `restore` also refuse, with or without `--allow-ai` and whether or not the provider
  that uses it is on, a non-empty service address (`SERVICE_URLS`: `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`,
  `EMBEDDING_BASE_URL`, `SPEAKING_TRANSCRIPTION_BASE_URL`, `YOUTUBE_API_BASE_URL`, `TELEGRAM_API_BASE_URL`,
  `QDRANT_URL`) that is not `https` on a public address. A host name is resolved on the host and refused when
  it does not resolve or any answer is not public. No flag or variable allows a refused value, and the message
  never quotes it. A new address setting in `compose.yaml` goes into that list. Tests replace the resolver and
  never query DNS. `stop`, `logs`, `backup` and `remove` do not check, so a refused instance can still be
  stopped and backed up.
- `remove` keeps data and backups; only `purge` deletes, after two typed confirmations. `restore` takes
  only the instance's own backups.
- Every instance's Compose network is pinned to one /28 derived from its instance number (pool
  `10.250.0.0/16`, numbers never reused) by the generated `override.yaml`; `FLH_AUTH_TRUSTED_PROXIES` is
  that network's gateway /32 and `up`, `upgrade` and `restore` refuse any other value unless it was chosen
  at `new`. An instance without a subnet is refused, not migrated.
- `prune` lists by default and deletes only with `--apply`: backups and restore leftovers older than the
  retention (never the newest backup) and removed instances older than the grace days. It never follows a
  symbolic link, calls no Docker command and exits 1 when an instance's newest backup is too old. The
  systemd units are generated, never installed, and are user units. The retention and grace days are the
  privacy drafts' promises; change them together.
- The proxy templates listen on loopback, overwrite `X-Forwarded-For`, send
  `Referrer-Policy: same-origin` (never `no-referrer`: the sign-in form would post `Origin: null`, which
  the application refuses), log no address or query string and
  keep nginx's error log off. The privacy drafts in `docs/invite/` state these; change them together.
- Agents never run these scripts against real Docker; tests and `drill.py` use a stand-in `docker`, and
  `drill.py` asserts every call the stand-in recorded has the isolated form.
- This is not accounts: do not add accounts or invitation codes to the application on its basis.
