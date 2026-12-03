# Public demo cold-start measurement (R6-DEM-011…014)

These tools measure how long a packaged public demo takes to become usable on a slow phone profile, and where its entry script's bytes come from. They are loopback only: nothing is installed, uploaded or deployed, and no Git is run.

| File | What it does |
|---|---|
| `measure.mjs` | Loads one served demo `RUNS` times. Each run uses a new browser, so nothing is cached. Reports FCP, LCP, ready, TTI (lab) and the entry script's timing and bytes, as medians. |
| `run.py` | Serves each given package with its own server binary on `127.0.0.1`, runs `measure.mjs` against it, stops the server, and writes `results.json` / `results.md`. Raw and gzip -9 sizes are computed from the package files. |
| `bundle_diff.mjs` | Compares two builds' entry scripts per source file, through their source maps. |
| `zh_on_demand.mjs` | Checks the 简体中文 catalog on demand (R6-I18N-006) in a served package: no request on a first visit, the first switch, back and forth, a failed request and its explicit retry, a reload with a stored choice. Not a timing tool. |

## Method (fixed; change it only with a new version of this README)

- **Browser:** Chromium driven by playwright-core 1.49.1. Nothing is downloaded: `CHROME` points at an installed Chromium.
- **Device:** 390×844 CSS px, DPR 2, mobile and touch, `en-US`.
- **CPU:** 4× slowdown (`Emulation.setCPUThrottlingRate`).
- **Network:** DevTools' Slow 4G preset, set through `Network.emulateNetworkConditions`:
  - 562.5 ms latency;
  - 180,000 B/s down;
  - 84,375 B/s up.
- **Cold start:** a new browser per run with the HTTP cache disabled, so each run is a first visit with no cache.
- **Five runs per build, medians reported.** The builds run one after another, in the order given.
- **Metrics** (milliseconds from navigation start):
  - **FCP** and **LCP**. LCP is the last candidate before the page is ready.
  - **ready:** the search box (`#library-query`) is present, visible and enabled, the first moment a visitor can act. Every demo build since FLH-073 has that box.
  - **TTI (lab):** the end of the last long task (> 50 ms), never earlier than ready, settled by a 5 s window with no long task. It is a lab approximation, not a field metric.
  - **entry JS download:** `responseEnd − responseStart` of the module script named in `index.html`.
  - **entry JS done:** its `responseEnd`.
  - The served `Content-Encoding` is recorded, because a server that does not compress changes every time figure.

## Run

The packages are directories made by `scripts/demo/flh076/package.sh`; a BLOCKED one is served with `-public-demo-allow-mechanical`.

```sh
CHROME=/usr/bin/chromium python3 -I -B scripts/validation/demo_perf/run.py /abs/new/out \
  --node-modules /abs/dir/with/playwright-core --runs 5 \
  before=/abs/pkg-before after=/abs/pkg-after
```

On the NAS, the R6 run used the `flh-fe-browser:d1118` container (Chromium 156), with Node 22.23.5 mounted from the host; that is the release lane's `box.sh`.

Bundle origin:

```sh
(cd web && VITE_FLH_PUBLIC_DEMO=1 npx vite build --sourcemap --outDir /abs/old)   # in each tree
node scripts/validation/demo_perf/bundle_diff.mjs OLD.js OLD.js.map NEW.js NEW.js.map /abs/out/diff
```

## Reading the numbers

- These are lab numbers from one host. Compare builds measured in the same session; do not compare them with field data.
- A packaged entry script carries its build label, so its size can differ by tens of bytes from a plain `vite build` of the same tree. Results: `docs/validation/demo-perf-20261123.md`, `docs/validation/demo-perf-20261123-zh-on-demand.md`.
