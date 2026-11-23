# The public demo in the workspace style: plan (方案，待 owner 确认)

R6-DEM-044, 2026-11-23. **Status: plan only, waiting for the owner. Nothing here is implemented in R6.** The owner's direction (relayed 2026-11-23): the public demo will later take the private workbench's look. That means `web/src/workspace.css`, its tokens under `:root[data-shell="workspace"]`, the left rail and dark by default (`docs/plans/WS-WORKSPACE-UI.md`). Until the switch, R6-DEM-034 stays correct: no workspace rule may reach the demo.

Facts below are from the R6 lane tree: integ/v1.1.0 @ 4209546f plus the demo-refresh changes; real run on the NAS.

## 1. Where things are today

| Piece | Workbench | Public demo |
|---|---|---|
| Entry | `main.tsx` → `App` (sets `data-shell="workspace"`) | `main.tsx` → `PublicDemoApp` (`VITE_FLH_PUBLIC_DEMO=1`; `App` is compiled out by `vite.config.ts` `demoScope`) |
| Stylesheets | `styles.css` (shared components), `workspace.css` (imported by `workspace.tsx`), `theme-endfield.css` (opt-in) | `styles.css`, `demo/demo.css` (imported by `PublicDemoApp.tsx`), and `theme-endfield.css` (imported by `main.tsx`, so it ships even though the demo never sets the theme) |
| Size | `workspace.css` 24,295 B raw / 5,527 B gzip -9; 142 rules, 36 custom properties | demo CSS bundle 55,724 B raw / 10,112 B gzip; entry JS 371,646 / 106,994 (docs/validation/demo-perf-20261123.md) |
| Layout | rail ≥ 1024 px, one-row strip below; skip control; section title `h1[tabindex=-1]`; focus rescue (`useFocusRescue`) | single column; header with labels and language; tour bar; start actions |

## 2. Files the switch touches

| File | Change | Owner today |
|---|---|---|
| `web/src/workspace.css` | Split into **tokens and the shell layout** (`workspace-tokens.css`, new) and **workbench-only rules**. The demo imports only the tokens and the shared layout. Scope the shared part to a new attribute such as `:root[data-shell="workspace"], :root[data-shell="demo"]`, or rename the attribute to a neutral `data-look="workspace"`. | demo-refresh |
| `web/src/workspace.tsx` | Export the brand and layout pieces the demo can reuse (`WorkspaceBrand`, a `ShellLayout` without the workbench's section list). `useWorkspaceShell` gains a `"demo"` variant. | demo-refresh |
| `web/src/PublicDemoApp.tsx` | Set the shell attribute. Use the rail for the demo's own places: Start, Examples, Comparisons, Search, Tour. These map to existing addresses, so **no new routes**. Drop `demo/demo.css` rules the tokens replace. | demo-refresh |
| `web/src/demo/demo.css` | Shrinks to the demo-only pieces: tour bar, evidence highlights, comparison layout, replay tag. Colours come from the tokens. | demo-refresh |
| `web/src/main.tsx` | Stop importing `theme-endfield.css` unconditionally; import it from the workbench path. This saves its share of the demo CSS (the file is 14,094 B raw). | shared (single owner needed) |
| `web/index.html` | The boot placeholder (`BootPlaceholder.test.ts`) uses the new tokens and dark by default, so the first paint does not flash light. | demo-refresh |
| `web/src/demo/catalogScope.ts` | Add the namespaces the reused shell code references (`ws`, possibly `nav`). CatalogScope.test.ts fails until this list matches the graph, which is the guard. | demo-refresh |
| `web/src/i18n/{en,zh-CN}.ts` | New keys only for demo rail labels, if the existing `demo.start.*` keys do not fit. Both catalogs together; nothing renamed. | hot file (namespace rule) |

No backend, route, API, artifact or `NewPublicDemoBoundary` change: the demo stays read-only and serves the same paths.

## 3. Bundle budget

- **CSS:** the demo gains the shared part of `workspace.css`. The whole file is 5,527 B gzip; the shared part should be well under that. It loses the Endfield theme (one change in `main.tsx`) and the `demo.css` rules the tokens replace.
  - **Budget:** demo CSS ≤ 10,112 B gzip, today's size. No CSS growth is accepted.
- **JS:** reusing the shell's components adds little (`workspace.tsx` is mostly CSS-driven). `useFocusRescue` is about 2 KB raw.
  - **Budget:** entry JS ≤ 371,646 B raw / 106,994 B gzip (the R6 base).
  - Take the Chinese-catalog split first, from demo-perf-20261123.md: −14.3 % raw. It leaves room, so the restyle can land without regressing the measured start (ready 2,588 ms on the R6 profile).
- **Measure each step** with `scripts/validation/demo_perf/run.py`, same profile, against the previous step's package. Record each result in a new `docs/validation/demo-perf-<date>.md`.

## 4. demoScope and i18n

- **`demoScope`** (`vite.config.ts`) is unaffected in mechanism: it still replaces `./App` and prunes catalogs. The reused shell modules join the demo's import graph, so `CatalogScope.test.ts` will name any namespace they need. Add it to `DEMO_MESSAGE_NAMESPACES`; never prune by hand.
- **Workbench-only text must not come along** (`nav.*` section names, `ws.settings` controls that do not exist in the demo). Keep the demo's rail labels in `demo.*`, or factor the shell so that the demo path does not reference `nav.*`. `DemoBuild.test.ts` proves the result on the real bundle: no private namespace, en/zh parity.
- **Language selector:** both apps already share `LanguageSelect`; the placement in the rail is the workbench's.

## 5. Tests and checks that must change

| Test | Today | After the switch |
|---|---|---|
| `web/src/demo/DemoBuild.test.ts` "contains none of the private workspace shell (R6-DEM-034)" | demo CSS/JS have no `data-shell`, no `ws-*` class | Invert to the new contract: the demo carries the **shared** tokens/layout and **none** of the workbench-only rules (list them by selector), still no `ws-nav` section list |
| `web/src/workspace.test.tsx` "scopes every rule in workspace.css to the private shell" | every selector starts with `:root[data-shell="workspace"]` | per file: workbench-only rules keep that prefix; shared rules accept the agreed shared selector |
| `web/src/workspace.test.tsx` "PublicDemoApp sets no data-shell" | asserts undefined | asserts the demo's value |
| `web/src/demo/demoStyles.test.ts`, `web/src/styles.test.ts`, `BootPlaceholder.test.ts` | read `demo.css` / `styles.css` / `index.html` rules | rewritten for the token files |
| `scripts/validation/demo_ux/accept_matrix.mjs` (101 class-selector uses), `demo_first_visit/accept_{a11y,guided,resilience}.mjs` (40 / 46 / 43) | locate by demo CSS classes | move to roles, names, text and addresses, as the R6 checks already do (`overflow_sweep.mjs`, `tour_history.mjs`, `workspace_a11y.mjs`, `workspace_vocab_nav.mjs`, and the R6-DEM-028 lookup) |
| `scripts/validation/demo_refresh/accept_paths.mjs`, `flh076/browser/accept.mjs` | 0 / 1 class uses | small or no change |
| `scripts/validation/demo_candidate/check_bundle.py` | refuses workbench chunk names and private routes | unchanged; confirm the shared shell module's chunk name does not match its `WORKBENCH_CHUNK` pattern |

## 6. Steps (each one reviewable, each one leaves the demo releasable)

1. **Selectors first, no visual change.** Move `accept_matrix.mjs` and the three first-visit suites to role, name, text and address locators. Gate: the R6 `check_package.sh --suites all` still passes on an unchanged package.
2. **Remove the Endfield theme from the demo.** Move its import out of `main.tsx`. Gate: `DemoBuild.test.ts` plus a new assertion that no `data-theme="endfield"` rule is in the demo CSS, and the bundle sizes.
3. **Split the Chinese catalog** (demo-perf-20261123.md option 1), owner-approved separately. Gate: `run.py` measurement.
4. **Split `workspace.css`** into shared tokens/layout and workbench-only rules, without visual change in the workbench. Gate: #173 browser checks 215/215, `workspace_a11y.mjs` 34/34, visual check.
5. **The demo takes the tokens** (dark by default, light by preference) **and the boot placeholder.** Rewrite `demo.css` to tokens. Gate: the overflow sweep, accept_a11y, contrast (axe), and the bundle budget.
6. **The demo takes the layout** (rail on desktop, strip on phones) for its own places. Gate: tour history, every walkthrough suite, the first-screen check at 320 px (the R6-DEM-028 rule), and the bundle budget.
7. **Docs.** `docs/PUBLIC_DEMO.md` (screens), `WS-WORKSPACE-UI.md` successor, and an AGENTS.md "Workspace shell" contract update (the DEM-035 hunk changes accordingly).

## 7. Decisions for the owner

1. **Shared selector:**
   - Options: extend `data-shell` to `"demo"`, or a neutral `data-look`.
   - Recommendation: `data-look="workspace"` on both apps, with `data-shell` kept for workbench-only rules. The R6-DEM-034 test then says what it means: "workbench-only rules stay out".
2. **Rail entries for the demo:** Start, Examples, Comparisons, Search, Tour (existing addresses), or keep the start actions and use only the tokens. Recommendation: tokens first (step 5), rail after a look at step 5.
3. **Order relative to the Chinese-catalog split:** recommended before step 5, so the budget has room.
