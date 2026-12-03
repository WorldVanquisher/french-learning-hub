# Public demo cold start: namespace split and the Chinese catalog on demand (R6-I18N-007, 2026-11-23)

Lab measurement of the two v1.3.0 i18n changes against v1.2.0, with the fixed method of
`scripts/validation/demo_perf/README.md`. It follows `demo-perf-20261123.md` ("Proposed split", option 1),
which is kept as it was. All results: lane tree; rerun on merged main needed.

- **Method (unchanged):** CPU 4×, DevTools Slow 4G (562.5 ms, 180,000 B/s down), 390×844 mobile, a new browser
  per run, 5 cold runs per build, medians; `run.py` serves each package with its own server binary on
  127.0.0.1 with gzip on.
- **Environment:** browser, real run. NAS, Arch Linux x86_64, 8 cores; container `flh-fe-browser:d1118`,
  Chromium 156.0.8078.79, playwright-core 1.49.1; Node 22.23.5, Go 1.26.5. Other jobs shared the host: load
  average 21.3 at the start of run 1, 6.4 at the start of run 2 (the builds ran in reverse order in run 2).
- **Evidence:** i18n lane handoff `evidence/I18N-007/` (`run1/`, `run2/`: per-run JSON, logs, `results.md`;
  package logs; load averages).

## Builds compared

All three are BLOCKED packages (`scripts/demo/flh076/package.sh`) of the same mechanical artifact
(`efe519e722e7df75`, manifest `1a50b28b…cd9f`), with build labels of equal length, so their entry scripts
differ only by the source change.

| label | source tree | what changed |
|---|---|---|
| v120 | integ/v1.2.0, tree `fad5ea69` | — |
| split | `fad5ea69` + the namespace split (i18n lane cp-004, tree `1cfa5ba3`) | catalogs as one module per namespace; the demo build inlines the demo's namespaces into one object (R6-WB-032/034) |
| ondemand | split + R6-I18N-006 | the demo's 简体中文 catalog is a separate chunk, requested on first need |

A plain `VITE_FLH_PUBLIC_DEMO=1 vite build` (no package label) gives entry scripts of 371,646 B (v120, the
owner's main figure), 371,646 B (split) and 321,266 B (ondemand).

## Results (medians of 5 cold runs, ms from navigation start)

| run | build | entry JS raw (B) | entry JS gzip -9 (B) | all JS raw / gzip -9 (B) | FCP | LCP | ready | TTI (lab) | entry JS download | entry JS done |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | v120 | 371,724 | 106,993 | 371,724 / 106,993 | 1,340 | 1,940 | 2,621 | 2,635 | 1,227 | 1,851 |
| 1 | split | 371,724 | 107,108 | 371,724 / 107,108 | 1,316 | 1,924 | 2,620 | 2,620 | 1,226 | 1,838 |
| 1 | ondemand | 321,344 | 92,297 | 374,432 / 108,209 | 1,312 | 1,816 | 2,485 | 2,485 | 1,134 | 1,741 |
| 2 | ondemand | 321,344 | 92,297 | 374,432 / 108,209 | 1,320 | 1,836 | 2,508 | 2,508 | 1,133 | 1,741 |
| 2 | split | 371,724 | 107,108 | 371,724 / 107,108 | 1,332 | 1,932 | 2,619 | 2,619 | 1,226 | 1,834 |
| 2 | v120 | 371,724 | 106,993 | 371,724 / 106,993 | 1,328 | 1,924 | 2,617 | 2,617 | 1,225 | 1,842 |

Every run served gzip. In run 1, two v120 runs (3,245 and 3,345 ms ready) fell in the high-load start; the
median is not affected and run 2 agrees.

| change | entry raw | entry gzip -9 | entry download | LCP | ready |
|---|---|---|---|---|---|
| v120 → split | 0 % | +0.11 % (+115 B) | 0 % | −0.8 % / +0.4 % | 0 % / 0 % |
| v120 → ondemand | **−13.6 %** (−50,380 B) | **−13.7 %** (−14,696 B) | −7.6 % / −7.5 % | −6.4 % / −4.6 % | **−5.2 % / −4.2 %** |

(Two figures: run 1 / run 2.)

How to read them:
- **The target is met:** the entry script is 13.6 % smaller than v1.2.0 (target: more than 10 %). The
  scratch estimate in `demo-perf-20261123.md` was −14.3 % raw; the measured figure is smaller because the
  on-demand loader, its two messages and the language selector's states add about 2.5 KB to the entry.
- **The split alone changes nothing a visitor sees:** identical entry size, gzip +115 B, same timings.
- **FCP is unchanged** (the static boot placeholder still paints first). LCP and ready move by about 100 ms,
  in line with the smaller download; as in the previous record, latency and the page's other requests
  dominate this profile.
- **Cost:** a visitor who chooses 简体中文 downloads 53,088 B raw / 15,887 B gzip -9 more (all JS of the
  ondemand build is 0.7 % raw / 1.1 % gzip larger than v120 in total). On this profile that is one more request,
  estimated at about 0.6–0.7 s (562.5 ms latency + about 90 ms transfer); not measured. A stored 简体中文 choice
  shows the bilingual loading status during that time; English visitors never request it.

## Behaviour unchanged

- `scripts/validation/demo_candidate/check_package.sh --suites all` on the ondemand and the v120 package, same
  host and browser: every stage PASS with identical counts (accept_matrix 1,387/1,387, accept_paths 112/112,
  accept_guided 252/252, accept_resilience 41/41, accept_a11y 107/107, overflow_sweep 308/308,
  tour_history 89/89, flh076 accept 37/0; boundary 24, writes 14 refused, examples 13/13). Evidence: handoff
  `evidence/I18N-008/`.
- `scripts/validation/demo_perf/zh_on_demand.mjs` (new, Chromium 156): first visit requests no Chinese chunk;
  first switch shows "Loading 简体中文…" and keeps the page, then Chinese in place; three round trips make one
  request; a failed request keeps English with an alert and no automatic retry, and choosing again loads it;
  a stored choice renders Chinese with no English title on the way, also after a reload; a failure at startup
  shows English and keeps the stored choice. 34 PASS, 0 FAIL (handoff `evidence/I18N-006/`).
- No message of a private namespace in any script of the three packages (0 of 2,415 private keys; 684 demo
  keys in v120/split, 686 in each ondemand script: the two new `language.*` messages).
