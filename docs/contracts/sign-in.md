# Opt-in sign-in (FLH_AUTH_MODE)

Contract for single-learner session sign-in and its Compose wiring.
Moved unchanged from `AGENTS.md` (lines 375–383 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## R6 release lane (opt-in sign-in, route inventory, release checks)

- `FLH_AUTH_MODE=off` (default) leaves `Routes()` unchanged. `session` (opt-in; adopted by
  recommendation, owner confirmation pending: `docs/validation/R6-AUTH-DECISION.md`) gates every API
  route at the root and under `/api` before any handler: anonymous only `/healthz`, `/readyz`,
  `GET`/`POST /auth/login`; password from `FLH_AUTH_PASSWORD_FILE` (0600), CLI `Authorization: Bearer`
  from `FLH_AUTH_TOKEN_FILE`; in-memory sessions, HttpOnly + SameSite=Strict cookie. Failed sign-ins
  are limited per client (`X-Forwarded-For` only from `FLH_AUTH_TRUSTED_PROXIES`); never make the
  limit global again. The limit holds for concurrent requests too: after the password is compared,
  the window is checked and a wrong password recorded under one lock, and a request that finds the
  window full answers `429` even with the correct password. Never split that check from the record.
  The browser boundary admits exactly one non-JSON browser body: the sign-in
  page's urlencoded `POST /auth/login` (or `/api/auth/login`) from the same or a trusted origin;
  never widen that exception. Compose forwards `FLH_AUTH_*`; `compose.auth.yaml` mounts the secrets directory
  read-only and `flh-daily.sh` layers it only in session mode. The public demo never wires it. It is
  single-learner access control, not accounts: do not build pilot accounts or invitations on it unasked.

## Real-user distribution (planned, NIGHT-20261201)

- Stage 1 (invite only, one instance per learner) uses `FLH_AUTH_MODE=session` unchanged:
  its own data directory, settings file, Compose project and password. It adds no account to
  the application. Its scripts and rules are in [invite.md](invite.md).
- Account mode (many learners in one process, one SQLite database per account) is a separate,
  default-off mode that may be built only under an assigned plan item. It must not change
  single-learner behaviour, must take the account only from the session, and must leave every
  paid provider off unless a per-account limit allows it. `internal/tenancy` is an unwired
  experiment, not that mode.
