# Invite instances: fixed networks, retention and recovery drill, 2026-12-02 (INV2-001…004)

Evidence for the second night's changes to `scripts/invite/` and [INVITE.md](../INVITE.md). Run on the
development machine with Go 1.26.5. Follows [INVITE-DRILL-20261201.md](INVITE-DRILL-20261201.md).

## What ran

`python3 -B scripts/invite/drill.py WORK_DIR` (exit 0, "drill all: OK", 180 checks `ok`, none FAIL): the real
`flh_invite.py` and `flh-daily.sh` in isolated mode, with the stand-in `docker` (`drill_docker_shim.py`) running
the locally built server as ordinary processes on 127.0.0.1. Instances alice, bruno, carol, dora, ezra,
synthetic text only. The stand-in now records every call; after **every** `flh_invite.py` command the drill
asserts that each recorded call is `compose -p flh-invite-NAME -f compose.yaml -f NAME/override.yaml --env-file
NAME/settings.env <config|ps|up|stop|start|restart|logs>` or `inspect flh-invite-NAME`, and that none names the daily
project or a daily path. It also emulates Docker's refusal of overlapping network pools on `up`.

`python3 -B -m unittest discover -s scripts/invite -p 'test_*.py'`: see RESULTS for the count.

## What did not run

Docker (build, containers, **networks: whether the app really sees the gateway as the proxy address**, whether the
pinned /28 is accepted next to the host's real networks), systemd timers (units were generated;
`systemd-analyze calendar` accepted the two default calendar values; nothing was installed or enabled), nginx,
cloudflared, TLS, logrotate, external requests. The recovery is the real script's `cp -a` and integrity checks,
but `compose stop/up/start` are emulated.

## Output (work directory replaced by `$WORK`)

```text
== entry: fixed networks (INV2-001)
  [ok] each instance has its own /28 inside 10.250.0.0/16 (alice 10.250.0.16/28, bruno 10.250.0.32/28)
  [ok] alice: FLH_AUTH_TRUSTED_PROXIES is the gateway 10.250.0.17/32 (['10.250.0.17/32'])
  [ok] bruno: FLH_AUTH_TRUSTED_PROXIES is the gateway 10.250.0.33/32 (['10.250.0.33/32'])
  [ok] the resolved Compose network is the instance's subnet and gateway ({'subnet': '10.250.0.16/28', 'gateway': '10.250.0.17'})
  [ok] the networks the shim created after `up` are exactly the two instances' subnets ({'flh-invite-alice': '10.250.0.16/28', 'flh-invite-bruno': '10.250.0.32/28'})

== entry: FLH_AUTH_TRUSTED_PROXIES (the client connects from 127.0.0.1, standing in for the proxy)
  [ok] proxy NOT trusted (the gateway 10.250.0.17/32 is not the client here): another visitor is locked out too (statuses [401, 401, 401, 401, 401, 429])
$ flh_invite.py up alice  -> exit 2
  [ok] flh_invite.py up exits 2
  [ok]   0 docker call(s), all in the isolated form
  [ok] a hand-edited FLH_AUTH_TRUSTED_PROXIES is refused before any docker call
$ flh_invite.py new carol --port-range 18341-18399 --trusted-proxies 127.0.0.1/32  -> exit 0
  [ok] flh_invite.py new exits 0
  [ok]   0 docker call(s), all in the isolated form
$ flh_invite.py up carol  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok]   10 docker call(s), all in the isolated form
  [ok] proxy trusted: the sixth failure of one visitor is limited (statuses [401, 401, 401, 401, 401, 429])
  [ok] proxy trusted: another visitor still signs in (status 204)
  [ok] proxy trusted: a forged left-hand address does not escape the limit (status 429)

== recovery (INV2-003): lost data, damaged database, damaged backup
$ flh_invite.py new dora --port-range 18341-18399  -> exit 0
  [ok] flh_invite.py new exits 0
  [ok]   0 docker call(s), all in the isolated form
$ flh_invite.py up dora  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok]   10 docker call(s), all in the isolated form
  [ok] dora signs in with its own password (status 204)
  [ok] dora: write a synthetic record (status 201)
  [ok] dora: write a synthetic record (status 201)
  [ok] dora: write a synthetic record (status 201)
$ flh_invite.py backup dora  -> exit 0
  [ok] flh_invite.py backup exits 0
  [ok]   8 docker call(s), all in the isolated form
  [ok] backup stops the service and starts it again, nothing else ([('flh-invite-dora', 'stop', []), ('flh-invite-dora', 'start', [])])
  [ok] the backup's own SHA256SUMS verify
  [ok] dora signs in with its own password (status 204)
  [ok] dora: write a synthetic record (status 201)
  [ok] dora signs in with its own password (status 204)
  [ok] the record written after the backup is there before the loss

-- A: the data directory is emptied by mistake
$ flh_invite.py stop dora  -> exit 0
  [ok] flh_invite.py stop exits 0
  [ok]   2 docker call(s), all in the isolated form
  [ok] nothing left in data/
$ flh_invite.py restore dora $WORK/instances/dora/data.backups/flh-20261202T063526Z  -> exit 0
  [ok] flh_invite.py restore exits 0
  [ok]   7 docker call(s), all in the isolated form
  [ok] restore stops the service, then `up -d --force-recreate` ([('flh-invite-dora', 'stop', []), ('flh-invite-dora', 'up', ['-d', '--force-recreate'])])
  [ok] A: logical content hash equals the backup's
  [ok] A: app.db bytes equal the backup's
  [ok] dora signs in with its own password (status 204)
  [ok] A: the three backed-up records are back, the later one is not
  [ok] the (empty) previous data directory is kept as data.before-restore-*

-- B: the database file is damaged
$ flh_invite.py stop dora  -> exit 0
  [ok] flh_invite.py stop exits 0
  [ok]   2 docker call(s), all in the isolated form
  [ok] the damaged file fails the integrity check (Parse error in 3rd command line argument: file is not a data)
$ flh_invite.py restore dora $WORK/instances/dora/data.backups/flh-20261202T063526Z  -> exit 0
  [ok] flh_invite.py restore exits 0
  [ok]   7 docker call(s), all in the isolated form
  [ok] B: logical content hash equals the backup's
  [ok] B: app.db bytes equal the backup's
  [ok] dora signs in with its own password (status 204)
  [ok] B: the three backed-up records are back, the later one is not
  [ok] the damaged files are kept in a second data.before-restore-*

-- C: the backup itself is damaged: refused, nothing changes
$ flh_invite.py restore dora $WORK/instances/dora/data.backups/damaged-copy  -> exit 1
  [ok] flh_invite.py restore exits 1
  [ok]   3 docker call(s), all in the isolated form
  [ok] a damaged backup stops nothing and starts nothing ([])
  [ok] the service still answers and the data is unchanged

== recovery: backup --all and retention (INV2-002)
$ flh_invite.py backup --all  -> exit 0
  [ok] flh_invite.py backup exits 0
  [ok]   24 docker call(s), all in the isolated form
  [ok] backup --all touched exactly the instances with a database, each stopped then started ({'flh-invite-bruno': ['stop', 'start'], 'flh-invite-carol': ['stop', 'start'], 'flh-invite-dora': ['stop', 'start']})
  [ok] every instance with a database has a backup
$ flh_invite.py prune  -> exit 0
  [ok] flh_invite.py prune exits 0
  [ok]   0 docker call(s), all in the isolated form
  [ok] dry run deletes nothing
$ flh_invite.py prune --apply  -> exit 0
  [ok] flh_invite.py prune exits 0
  [ok]   0 docker call(s), all in the isolated form
  [ok] prune --apply deletes the 20-day-old backup and the 15-day-old partial copy, keeps the newest
  [ok] prune made no docker call
  [ok] the live data is untouched by prune
$ flh_invite.py new ezra --port-range 18341-18399  -> exit 0
  [ok] flh_invite.py new exits 0
  [ok]   0 docker call(s), all in the isolated form
$ flh_invite.py up ezra  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok]   10 docker call(s), all in the isolated form
  [ok] ezra signs in with its own password (status 204)
  [ok] ezra: write a synthetic record (status 201)
$ flh_invite.py remove ezra  -> exit 0
  [ok] flh_invite.py remove exits 0
  [ok]   2 docker call(s), all in the isolated form
$ flh_invite.py prune --apply  -> exit 0
  [ok] flh_invite.py prune exits 0
  [ok]   0 docker call(s), all in the isolated form
  [ok] a removed instance younger than the grace days is kept
$ flh_invite.py prune --apply  -> exit 0
  [ok] flh_invite.py prune exits 0
  [ok]   0 docker call(s), all in the isolated form
  [ok] a removed instance older than the grace days is deleted by prune
  [ok] prune of a removed instance made no docker call

== recovery: systemd unit generator (generates only)
$ systemd/render.py --out $WORK/units  -> exit 0
  [ok] systemd/render.py --out exits 0
  [ok]   0 docker call(s), all in the isolated form
  [ok] four unit files, no docker call
  [ok] systemd-analyze accepts OnCalendar=weekly
  [ok] systemd-analyze accepts OnCalendar=daily

drill all: OK
```
