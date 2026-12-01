# Invite instances: local drill, 2026-12-01 (proposed FLH-156…158)

Evidence for `scripts/invite/` and [INVITE.md](../INVITE.md). Run on the development machine with Go 1.26.5.

## What ran

`python3 -B scripts/invite/drill.py WORK_DIR` (exit 0): the real `flh_invite.py` and `flh-daily.sh` in
isolated mode, with a stand-in `docker` (`drill_docker_shim.py`) that runs the locally built server as
ordinary processes on 127.0.0.1, two instances, synthetic text only.

`python3 -B scripts/release/anonymous_probe.py WORK_DIR --auth session --expect-no-2xx` (exit 0): 75
private GET routes, 0 answered 2xx, 75 answered 401.

## What did not run

Docker (build, containers, networks, so the proxy address the app really sees), nginx (`nginx -t`
blocked: not installed), cloudflared, TLS, logrotate, any external request. The backup/restore code is the
real script, but `compose config/stop/start/up` are emulated.

## Output (work directory replaced by `$WORK`)

```text
drill: local processes and a docker SHIM; no container, tunnel, nginx or TLS is involved
$ flh_invite.py new alice --port-range 18341-18399  -> exit 0
  [ok] flh_invite.py new exits 0
$ flh_invite.py new bruno --port-range 18341-18399  -> exit 0
  [ok] flh_invite.py new exits 0
$ flh_invite.py check all  -> exit 0
  [ok] flh_invite.py check exits 0
$ flh_invite.py up all  -> exit 0
  [ok] flh_invite.py up exits 0

== entry: probe and isolation
$ probe.py http://127.0.0.1:18341 --host flh-alice.vanquisher.world --delay 0  -> exit 0
  [ok] probe.py http://127.0.0.1:18341 exits 0
 158  anonymous read refused
  98  anonymous write refused
   1  cross-site browser request refused
   2  foreign Origin refused
   1  form post refused
   1  liveness
   2  other Host refused
   1  readiness
   1  sign-in is on
probe: OK (265 requests)
$ probe.py http://127.0.0.1:18342 --host flh-bruno.vanquisher.world --delay 0  -> exit 0
  [ok] probe.py http://127.0.0.1:18342 exits 0
 158  anonymous read refused
  98  anonymous write refused
   1  cross-site browser request refused
   2  foreign Origin refused
   1  form post refused
   1  liveness
   2  other Host refused
   1  readiness
   1  sign-in is on
probe: OK (265 requests)
  [ok] alice signs in with its own password (status 204)
  [ok] session cookie is Secure
  [ok] session cookie is HttpOnly
  [ok] session cookie is SameSite=Strict
  [ok] alice's password does not open bruno (status 401)
  [ok] alice's cookie does not open bruno (status 401)
  [ok] alice's cookie opens alice (status 200)
  [ok] signed-in write with the public https Origin (status 201)
  [ok] signed-in write with another instance's Origin is refused (status 403)
  [ok] alice refuses bruno's Host (status 403)

== entry: FLH_AUTH_TRUSTED_PROXIES (the client connects from 127.0.0.1, standing in for the proxy)
  [ok] proxy NOT trusted (172.16.0.0/12): another visitor is locked out too, even with the right password (statuses [401, 401, 401, 401, 401, 429])
$ flh_invite.py up alice  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok] proxy trusted: the sixth failure of one visitor is limited (statuses [401, 401, 401, 401, 401, 429])
  [ok] proxy trusted: another visitor still signs in (status 204)
  [ok] proxy trusted: a forged left-hand address does not escape the limit (status 429)

== lifecycle: backup, loss, restore
$ flh_invite.py up all  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok] alice signs in with its own password (status 204)
  [ok] alice: write a synthetic record (status 201)
  [ok] bruno signs in with its own password (status 204)
  [ok] bruno: write a synthetic record (status 201)
  [ok] alice signs in with its own password (status 204)
  [ok] bruno signs in with its own password (status 204)
$ flh_invite.py backup all  -> exit 0
  [ok] flh_invite.py backup exits 0
  backup files: SHA256SUMS, app.db, app.db-shm, app.db-wal
  [ok] both instances answer again after the backup
  [ok] alice signs in with its own password (status 204)
  [ok] alice: write a synthetic record (status 201)
$ flh_invite.py stop alice  -> exit 0
  [ok] flh_invite.py stop exits 0
  simulated loss: removed every file in alice/data
$ flh_invite.py restore alice $WORK/instances/bruno/data.backups/flh-20261201T095405Z  -> exit 2
  [ok] flh_invite.py restore exits 2
$ flh_invite.py restore alice $WORK/instances/alice/data.backups/flh-20261201T095405Z  -> exit 0
  [ok] flh_invite.py restore exits 0
  [ok] alice signs in with its own password (status 204)
  [ok] restored records equal the records at backup time (the later one is gone) (2 records)
  [ok] bruno signs in with its own password (status 204)
  [ok] bruno unchanged

== lifecycle: upgrade, remove, recover
$ flh_invite.py upgrade all  -> exit 0
  [ok] flh_invite.py upgrade exits 0
  [ok] alice signs in with its own password (status 204)
  [ok] bruno signs in with its own password (status 204)
  [ok] data intact after upgrade
$ flh_invite.py remove bruno  -> exit 0
  [ok] flh_invite.py remove exits 0
  [ok] removed instance no longer answers
  [ok] removed instance's data is kept
$ flh_invite.py recover bruno  -> exit 0
  [ok] flh_invite.py recover exits 0
$ flh_invite.py up bruno  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok] bruno signs in with its own password (status 204)
  [ok] data intact after recover

== lifecycle: password reset, export request (docs/INVITE.md)
$ flh_invite.py stop alice  -> exit 0
  [ok] flh_invite.py stop exits 0
$ flh_invite.py up alice  -> exit 0
  [ok] flh_invite.py up exits 0
  [ok] the old password no longer signs in after stop + up (status 401)
  [ok] alice signs in with its own password (status 204)
  [ok] the new password does, and the data is there
$ flh_invite.py backup alice  -> exit 0
  [ok] flh_invite.py backup exits 0
  [ok] the single export file passes integrity_check and holds the record

== lifecycle: deletion request for alice
  an off-machine copy of one backup was made first (offsite/)
$ flh_invite.py remove alice  -> exit 0
  [ok] flh_invite.py remove exits 0
$ flh_invite.py purge alice  -> exit 0
  [ok] flh_invite.py purge exits 0
  [ok] no file under the instance root holds DRILL-ALICE-premier-7c1f
  [ok] no file under the instance root holds DRILL-ALICE
  [ok] checklist search finds the remaining copy outside the root, and only that (offsite/alice-copy/app.db)
  why it must be deleted: the copy can still bring the data back
$ flh_invite.py new alice --port-range 18341-18399  -> exit 0
  [ok] flh_invite.py new exits 0
$ flh_invite.py restore alice $WORK/instances/alice/data.backups/alice-copy  -> exit 0
  [ok] flh_invite.py restore exits 0
  [ok] alice signs in with its own password (status 204)
  [ok] restoring the off-machine copy brings the deleted records back
$ flh_invite.py remove alice  -> exit 0
  [ok] flh_invite.py remove exits 0
$ flh_invite.py purge alice  -> exit 0
  [ok] flh_invite.py purge exits 0
  [ok] after deleting the off-machine copy no file anywhere in WORK_DIR holds alice's text (logs included)
  [ok] bruno signs in with its own password (status 204)
  [ok] bruno unchanged at the end

drill all: OK
```
