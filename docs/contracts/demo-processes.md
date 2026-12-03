# Listener address and demo processes

Contract for `LISTEN_HOST` and the FLH-034 demo launcher.
Moved unchanged from `AGENTS.md` (lines 438–445 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## FLH-036 listener and demo processes

- Optional `LISTEN_HOST` (IP literal only) makes the server listen on
  `LISTEN_HOST:PORT`. Empty or unset keeps `":" + PORT` (all interfaces), so
  Compose and the default behaviour are unchanged.
- The FLH-034 demo binds `127.0.0.1` and refuses occupied ports before any
  launch or seed. It signals only processes whose PID, start time and command
  line match its records (`proc_guard.py`; Linux or macOS). Any failure stops
  its own children and exits non-zero. Contract:
  `docs/plans/FLH-036-knowledge-demo.md`.
