# FLH-155: public demo go-live at flh.vanquisher.world (v130-rc3)

Status: **PROPOSAL, nothing installed, published or changed in DNS.** The
owner runs every step. It replaces the package, rollback and proxy-logging
parts of [FLH-081](FLH-081-public-demo-deployment.md); that document stays as
the record of 2026-10-15.

Owner decision already taken (2026-12-01): publish the **read-only synthetic
demo** first; multi-user work is separate.

## Releases

| Role | Package | Tarball SHA-256 | Artifact |
| --- | --- | --- | --- |
| Release | `flh-public-demo-v130-rc3` | `5143e20b90cd6ece7fc59383b9ec815298c620c7ed3f78f6d52bb3e0905865c4` | `ac6232c06e99e7d8`, manifest `c076f01822f9e5a3d0383f9014955158eac021b98804edf64b2652f1ae094d2c` |
| Rollback (named by the owner) | `flh-public-demo-flh081-rc1` | `536966c46cc3ed70d201fbd2439cd0e1eb3c047151af86de011d8580bb3981df` | `d025f217f4d76396`, manifest `dfe6e94de6664c18be2ae65a27ad9b6c107e7ceefb56a1627fe3f54d4788bcab` |
| Fallback (page only) | `flh-public-demo-v130-base` | `145e5653eec7590365a29a208ca94d1166ad5ea8f0318f5af17d1f748535d569` | `ac6232c06e99e7d8`, manifest `55277e4f0b0fb2fb449ccf2d089b6b03fbbfbd7160661ef0d30e6eeaf2e4c7d0`; same binaries and vectors as v130-rc3 |

- **v130-rc3** is built from the committed tree
  `3b3fd27a88c0a907cbb1b8f3ba568435ee0bb1f4` (its source label), which holds
  the go-live change (privacy text on the page, proxy log settings in the
  template). Merge the release branch keeping that commit (no squash), or the
  package's revision no longer resolves on the main line.
- It replaces `v130-rc2` (source label `09e991b`, the same tree before the
  history was rewritten to drop a commit-message trailer; that commit is no
  longer on the pushed branch). rc2 and rc3 hold the same server binaries,
  vectors, fixtures, provenance, stylesheet and Chinese catalog chunk and the
  same page text; they differ in the build identifier (so the entry script, its
  name and `index.html`), the database's timestamps (so `manifest.json`) and
  `RELEASE.json`. Do not deploy rc2.
- It replaces `v130-rc1`, which was built from an uncommitted tree on `98c089a`.
  rc1 and rc3 hold identical server binaries, vectors, fixtures,
  provenance, stylesheet and Chinese catalog chunk. They differ in the build
  identifier (so the entry script, its name and `index.html`), the database's
  timestamps (so `manifest.json`) and `RELEASE.json`. Do not deploy rc1: the
  outside acceptance script now expects rc3.
- **v130-base** is `98c089a` without the go-live change.
- **flh081-rc1** predates the public-field rule: `public_provenance.py check`
  refuses it because its `RELEASE.json` and `artifact/provenance.json` hold the
  private encoder address. Neither file is served (404, checked on loopback),
  so the exposure is limited to anyone who is given the package files.
  [PUBLIC_DEMO.md](../PUBLIC_DEMO.md) says such a package is never a public
  rollback target. Using it is an owner exception.
- **Which rollback:** a fault in the page only → v130-base (passes every
  non-browser gate). A fault in the server or artifact → flh081-rc1 (the only
  older, independent build), or take the site offline.

**Vectors:** real-model (pinned E5 deployment). No new embedding call: the
completed 2026-11-12 work directory matches the current plan
(`536021a4…`, 23 of 23 positions), and `prepare import` sent nothing.

## Shape

| Item | Value |
| --- | --- |
| Hostname | `flh.vanquisher.world` |
| Demo listener | `127.0.0.1:18970` |
| Proxy | nginx on `127.0.0.1:18971` |
| Ingress | Cloudflare Tunnel (outbound only), **recommended, to be confirmed** |
| Account, layout | `flh-demo` system user; `/srv/flh-demo/{archive,releases,current}`, root-owned, read-only |
| Logs | Request log without address, query string or browser details, at most 14 days; **no** nginx error log; `cloudflared` `loglevel: fatal`; the server logs only startup and shutdown |

The configuration files (`flh-public-demo.service`, `nginx.conf`,
`nginx-flh-public-demo.conf`, `flh-public-demo.logrotate`,
`cloudflared-config.yml`), their SHA-256 list, the step-by-step owner manual
and the outside acceptance script are kept in the owner's handoff, outside the
repository. Against FLH-081:

- **Unit:** same directives.
- **nginx:** the access log moves to `/var/log/flh-public-demo/` with its own
  rotation (so it cannot collide with the distribution's rotation of
  `/var/log/nginx`), and `error_log` is `/dev/null`. FLH-081's error log at
  `warn` would have recorded visitor addresses and search words for every
  rate-limited request.
- **cloudflared:** adds `loglevel: fatal`.

**Cost of that privacy choice:** proxy and tunnel faults leave only status
codes in the request log. To diagnose, raise the level temporarily, restore it
and delete what was written.

## DNS and ingress: the owner's choice

Read on 2026-12-01: `vanquisher.world` uses Namecheap BasicDNS; the apex points
to GitHub Pages (the blog); MX and SPF are Namecheap email forwarding;
`flh.vanquisher.world` does not exist; there is no `www` record.

| Option | DNS change | Email forwarding | Public inbound / home address | Money | Notes |
| --- | --- | --- | --- | --- | --- |
| **A. Cloudflare Tunnel** (recommended) | Move the whole zone's nameservers to Cloudflare | **Namecheap forwarding stops; recreate it** (Cloudflare Email Routing, receive and forward only) | None / hidden | Free tier | Blog records must be recreated as DNS only. Cloudflare terminates TLS and sees visitors |
| B. Small VPS | One `A` record `flh` at Namecheap | Unchanged | On the VPS / hidden | Paid, monthly | Runs the self-contained package with nginx and a certificate; one more host to patch |
| C. Router port forward + Let's Encrypt | One `A` (or dynamic DNS) record at Namecheap | Unchanged | Ports 80/443 open / **exposed** | Free | Impossible behind carrier NAT (not tested); changing home address; NAS directly reachable |
| D. Tailscale Funnel | None | Unchanged | None / hidden | Free | Only `<node>.<tailnet>.ts.net`; publishes those names; a **temporary preview**, not the goal |

Provider behaviour in this table is general knowledge and was not verified
against an account; check the plan pages before acting.

**Recommendation (to be confirmed): A.** It is free, opens no inbound port and
hides the home address. Its price is a one-time move that touches the blog and
email, so do it with the record-by-record list in the owner manual. If email
must not be touched, choose B.

With option A, keep the zone features that alter responses off for this host
(email obfuscation, Rocket Loader, web analytics injection, bot cookies): the
page says there are no cookies, analytics or third-party scripts, and the
acceptance script fails on a changed page or a cookie.

## Acceptance

Done on loopback on 2026-12-02, as an unprivileged user, without systemd:

- `check_package.sh` (browser skipped) passed for v130-rc3: identity,
  boundary, live, writes, examples, stop (it passed for v130-base in the
  earlier run that built it);
- the outside script in loopback mode: 52 checks passed for v130-rc3 with the
  write probes; the read-only run passed for v130-base (36 checks; rerun on
  2026-12-02) and for flh081-rc1 with `--expect rollback` (33 checks; the
  2026-12-01 run, not repeated);
- `check_served.py`: 7 of 7 for v130-rc3;
- the v130-rc3 server log held only startup and shutdown lines, also after a
  request carrying marker strings in the query, headers, path and body (the
  server logs no request lines; the nginx log was not exercised).

**Not run:** a real browser; `nginx -t`, rate limiting, TLS, headers, redirect,
systemd sandboxing, log rotation, the tunnel and DNS. The owner manual covers
them after installation.

## Open points

- The privacy text states the proxy configuration. Another ingress or host must
  keep the same logging, or change the text. `deploy/aws/host/flh-public-https`
  does not (it logs the `combined` format).
- Retrieval quality is not claimed.
- Monitoring is not part of this step.
