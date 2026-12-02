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
  off, a changed public host and, without `--allow-ai`, any provider or key.
- `remove` keeps data and backups; only `purge` deletes, after two typed confirmations. `restore` takes
  only the instance's own backups.
- The proxy templates listen on loopback, overwrite `X-Forwarded-For`, log no address or query string and
  keep nginx's error log off. The privacy drafts in `docs/invite/` state these; change them together.
- Agents never run these scripts against real Docker; tests and `drill.py` use a stand-in `docker`.
- This is not accounts: do not add accounts or invitation codes to the application on its basis.
