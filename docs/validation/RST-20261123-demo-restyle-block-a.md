# Public demo restyle, Block A: steps 1, 2 and 4 without a visual change (RST-002…005, 2026-11-23)

Plan: `docs/plans/DEMO-WORKSPACE-STYLE.md` §6 steps 1, 2 and 4 (step 3, the Chinese catalog on demand, is the
i18n lane's). Restyle lane, R6-20261122-w7, base integ/v1.2.0 tree `fad5ea69`. Status: done in the lane tree,
按推荐，待 owner 确认; rerun on merged main needed. The demo's and the workbench's look are unchanged; steps 5
and 6 (the demo taking the look) are a separate prototype, not in this change.

## What changed

| Step | Change |
| --- | --- |
| 1 | `scripts/validation/demo_ux/accept_matrix.mjs` and `demo_first_visit/accept_{a11y,guided,resilience}.mjs` find elements by role, accessible name, visible text, the element ids the components set for focus and links, and the address. No demo style class is used (0 left). Each suite keeps its selectors in `S`. The matrix's old-layout self-test also writes an identifier without break points into one evidence value, so it does not depend on one stored value's width (it went blind under the workspace type scale in the step 5 prototype). |
| 2 | `web/src/main.tsx` no longer imports `theme-endfield.css`; `web/src/workspace.tsx` does (after `styles.css`, which it imports first so the workbench cascade is unchanged). `DemoBuild.test.ts`: the demo CSS carries no rule that needs `data-theme="endfield"`. |
| 4 | `web/src/workspace.css` split into `workspace-tokens.css` (82 rules: colour and type tokens, type scale, shell layout, shared component colours, focus, reduced motion) and `workspace.css` (53 workbench-only rules: settings, records, candidates, entry preview, workbench-only tags). Both keep `:root[data-shell="workspace"]` (`workspace.test.tsx`). |

## Evidence (NAS, Arch x86_64; node 22.23.5, go 1.26.5, Python 3.14.9)

- **Step 1 gate** (browser: container `flh-fe-browser:d1118`, Chromium 156.0.8078.79, playwright-core 1.49.1).
  `check_package.sh --suites all` on an unchanged base package (`flh-public-demo-rst-base-BLOCKED`, mechanical
  artifact `efe519e722e7df75`): PACKAGE CHECK PASSED with the old suites and with the new ones, the same counts:
  accept_matrix 1387, accept_paths 112, accept_guided 252, accept_resilience 41, accept_a11y 107,
  overflow_sweep 308, tour_history 89, flh076 37/0.
- **Step 2 sizes** (plain `VITE_FLH_PUBLIC_DEMO=1` builds without a build id; gzip -9 by Python with mtime 0, as
  `scripts/validation/demo_perf/run.py`): demo CSS 55,724 → 45,327 B raw, 10,093 → 8,483 B gzip (GNU `gzip -9`:
  10,112 → 8,502). Entry JS unchanged: 371,646 B raw, 106,946 B gzip. The new DemoBuild test fails on the base tree
  and passes here.
- **Step 4 split**: the same 135 rules before and after (selector, media, declarations), each file in the original
  relative order.
- **No visual change in the workbench** (browser, same seeded data served twice): computed styles of every element
  and pseudo-element plus a full-page pixel comparison, 120 screens (13 sections, `/?portal` and an opened record; the
  standard and Endfield themes; dark and light schemes; 1280 desktop and 390 phone). Result: **0 computed-style
  differences**; pixel differences at most 0.0114 % of a screen, under the 0.02 % threshold. The threshold comes from
  a control run of the base against itself, which differs by 52 and 60 pixels on the entry preview.
  - A first run caught a real regression and it was fixed: with the theme imported before `styles.css`, two Endfield
    styles changed (a button's weight 700 → 600, a membership panel's border colour).
- **#173 workbench checks**: nav 46/46, evidence 35/35, narrow 13/13, portal 40/40, visual 18/18, verify 5/5,
  vocabulary walkthrough 58/58 (215/215); `scripts/validation/demo_refresh/workspace_a11y.mjs` 34/34 (axe-core 4.10.2).
- **Repository checks**: `gofmt -l` 0 files; `go vet` ok; `go test ./...` 33 ok, 0 FAIL;
  `python_suites.py --hermetic` ALL PASSED, 6/6 suites (counts: `docs/validation/R6-PYTHON-SUITES.json`, unchanged); `npm run typecheck` ok; `npm test` 91 files, 878/878 (low load); `npm run build` ok; `case_collisions.py` 0 groups.
