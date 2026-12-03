# R6-I18N-005: the Chinese catalog on demand in the public demo — design

Status: **implemented in the i18n lane (R6-20261122-w7), 按推荐，待 owner 确认** (OWNER-DECISIONS-v1.2 G3,
RELEASE-PLAN §7 option C). Builds on the namespace split (R6-WB-031…035, the first v1.3.0 commit).
Source of the idea and its measurement: `docs/validation/demo-perf-20261123.md`, "Proposed split", option 1.

## Goal

The public demo's entry script carries both message catalogs, although English is the default on first use
(FLH-083) and most first visits never show Chinese. Move the Chinese catalog into its own chunk that the
demo requests only when 简体中文 is needed. Target: entry JS at least 10 % smaller than v1.2.0
(371,646 B raw), every demo behaviour test unchanged.

## Scope decision: public demo only; the private workbench is unchanged

| Option | For | Against |
| --- | --- | --- |
| A. Public demo only (chosen) | The demo is the cold, slow-network first visit the measurement is about; the workbench is a local, warm, single-learner app where 50 KB is noise | Two catalog sources (eager and on-demand) to keep tested |
| B. Workbench too | One code path | Adds a loading state and a request to the daily app for no measurable gain; changes a daily workflow |

**Recommendation and default: A** — 按推荐，待 owner 确认. Undo: drop the resolver line in `vite.config.ts`
(the demo then bundles the eager source again; nothing else changes).

## Design

### Where the Chinese catalog comes from

- `web/src/i18n/zhCatalog.ts` (eager, the default): imports `./zh-CN` statically and exports it as ready.
  The workbench and every test use it; the workbench build is byte-for-byte the same code path as today.
- `web/src/i18n/zhCatalog.onDemand.ts`: exports a loader, `import("./zh-CN")`, nothing static.
- `web/vite.config.ts`'s existing demo-only `demoScope` plugin resolves `./zhCatalog` imported by
  `src/i18n/index.tsx` to the on-demand module — the same mechanism that already swaps `./App` for an empty
  component in demo builds. Rollup then emits `zh-CN` (pruned and inlined to the demo's namespaces by the
  existing `inlineCatalogEntry` transform) as its own chunk.
- No change to `main.tsx` (the restyle lane edits its theme imports) or to `PublicDemoApp.tsx`.

### State machine (`LocaleProvider`, `web/src/i18n/index.tsx`)

The provider keeps the **shown** locale (whose catalog is loaded) and, at most, one **pending** locale.

| Moment | What the visitor sees | Stored choice (`flh.ui-locale.v1`) |
| --- | --- | --- |
| First visit / stored `en` | English at once (entry script only) | unchanged |
| Stored `zh-CN`, catalog not yet loaded | A bilingual "Loading… · 正在加载…" status, the same text and class as `index.html`'s boot placeholder, until the chunk arrives (one request, started when the i18n module is evaluated, before the first render) — never an English flash | unchanged |
| …chunk arrives | 简体中文 | unchanged |
| …chunk fails (offline, server gone) | English, with a notice in the language selector: Chinese could not be loaded, choose it again to retry | kept `zh-CN` (the next visit tries again) |
| Switch en → zh-CN, first time | The page stays in English and interactive; the selector shows 简体中文 and a "Loading 简体中文…" status (`aria-busy`) | written when the catalog has arrived |
| …chunk arrives | Re-render in Chinese in place (drafts, selections, scroll kept, as today) | `zh-CN` |
| …chunk fails | Selector back to English, notice as above; choosing 简体中文 again retries | unchanged |
| Switch back to en while pending | English at once; the late result is cached but not applied | `en` |
| Any later switch | Instant (the catalog stays in memory) | as chosen |

Rules kept from FLH-083: English default regardless of the browser; unavailable storage or an invalid value
means English; switching never remounts the tree. New text (`language.loading`, `language.loadFailed`) is in
both catalogs; while the Chinese catalog is unavailable, the English one is the one shown.

### Failure and offline

- A failed `import()` is retried only by an explicit choice, never automatically (AGENTS.md: no automatic
  retry systems). Each retry calls the loader again; the browser test proves a retry after a failed request
  loads the chunk.
- The static boot placeholder in `index.html` still covers a missing entry script; the provider's own loading
  status covers only the Chinese chunk.

### Keeping the demo's catalog scope

- The Chinese chunk goes through the same `inlineCatalogEntry` transform as before, so it holds only
  `DEMO_MESSAGE_NAMESPACES`. `DemoBuild.test.ts` reads every emitted `.js` file, chunks included, so its
  R6-DEM-007 leak and parity checks cover the new chunk unchanged.
- A new build test proves the split: the entry script carries no Chinese message and the Chinese chunk carries
  every demo key, nothing else.
- The FLH-076/079 package leak gates scan every file of the package, chunks included.

## Tests

- Unit (vitest, jsdom, the on-demand module mocked with a controllable loader): first switch shows the busy
  state and then Chinese; switching back while pending; failure → English + notice → retry succeeds; stored
  `zh-CN` renders the boot status first, never English; failure at boot → English + notice, stored choice
  kept; the eager source renders Chinese synchronously (workbench unchanged).
- Build: entry script without Chinese text, Chinese chunk with exactly the demo keys.
- Browser (Chromium, served demo build): first switch, back and forth, failed request then retry, reload keeps
  the language.

## Measurement

`scripts/validation/demo_perf/run.py` (fixed method: CPU 4×, Slow 4G, 390×844, 5 cold runs, medians) on
v1.2.0, the split tree and this tree, all in one session; results in `docs/validation/demo-perf-<date>.md`.
