# FLH-160 — Invite instances refuse service addresses that are not public

Owner decision N10 (2026-12-02): turn the documented limit about
`OPENAI_BASE_URL` into a code check that refuses private, tailnet and loopback
addresses.

## Files

- `scripts/invite/flh_invite.py`, `scripts/invite/test_service_urls.py`
- `scripts/ci/python_suites.py` (the new test file is a required file of the
  `invite` suite)
- `docs/INVITE.md`, `docs/ARCHITECTURE.md`, this plan
- the generated test counts under `docs/validation/`
- `docs/contracts/invite.md` and `docs/releases/v1.4.0.md` are handed over as
  patches

## Rules

1. `up`, `upgrade` and `restore` check `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`,
   `EMBEDDING_BASE_URL`, `SPEAKING_TRANSCRIPTION_BASE_URL`,
   `YOUTUBE_API_BASE_URL`, `TELEGRAM_API_BASE_URL` and `QDRANT_URL` whenever the
   value is not empty, whether or not the provider that uses it is on.
2. Accepted: `https` to a public IP literal, or to a host name whose every
   resolved address is public. Everything else is refused, including a name that
   does not resolve.
3. No flag or variable allows a refused value. The message names the setting and
   the reason and never quotes the value.
4. `check`, `stop`, `logs`, `backup`, `remove`, `recover`, `purge`, `list`,
   `prune` and `new` do not check: none of them creates a container from the
   settings, and an instance with a refused value must stay stoppable and
   backed up.

## Out of reach

Resolution inside the container, DNS changes after the check, redirects from a
public server, public addresses that forward to the operator's machines, and
Docker or Compose run by hand. `docs/INVITE.md` section 11 lists them.

## Verification

`python3 -B -m unittest discover -s scripts/invite -p 'test_*.py'`: the tests
replace `socket.getaddrinfo`, so they resolve nothing, and use the stand-in
`docker`. Real DNS and real Docker were not run.
