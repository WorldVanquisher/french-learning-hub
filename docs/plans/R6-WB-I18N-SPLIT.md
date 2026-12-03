# R6-WB-031..035: split the message catalogs by namespace — design and integration

Status: **generator and checks committed; the split itself is applied at integration, last**
(按推荐，待 owner 确认). Lane workbooks, run R6-20261122, base 9f09c6f.

## Why

`web/src/i18n/en.ts` and `zh-CN.ts` (3,098 keys each, 65 namespaces, ~3,300 lines) are the hottest
shared files: every lane appends to them, the R6 rules need a special procedure for them, and a
duplicate key silently replaces a message.

## Layout after the split

```
web/src/i18n/en.ts             gathers ./en/<ns>.ts; exports en, MessageKey (unchanged names)
web/src/i18n/zh-CN.ts          gathers ./zh-CN/<ns>.ts; exports zhCN: Record<MessageKey, string>
web/src/i18n/en/<ns>.ts        export const messages = { "<ns>.…": "…", … } satisfies Record<string, string>;
web/src/i18n/zh-CN/<ns>.ts     import type { messages as en } from "../en/<ns>";
                               export const messages: Record<keyof typeof en, string> = { … };
web/src/i18n/catalogKeys.test.ts   (regenerated) each key once, in its namespace's file; same keys per namespace
```

- `<ns>` is the key up to its first dot (65 today: `app`, `demo`, `speaking`, `vocabulary`, …). Keys keep
  their full names, so every `t("…")` call, test and grep is unchanged. `index.tsx`, `MessageKey` and every
  importer are unchanged.
- Per namespace the zh-CN type is exactly the English key set: a missing or extra key fails `tsc`
  (R6-WB-033), and the generated test says which namespace differs.
- Entries keep their order inside a namespace, their exact source text and the `//` lines above them;
  wrapped entries are written on one line (values byte-identical, checked by `verify`).
- A lane adds keys to its own namespace files only — a real per-lane file instead of a block convention.

## Generator (`tools/workbooks/flh_workbooks/i18n_split.py`, standard library)

```bash
cd tools/workbooks
python3 -B -m flh_workbooks.i18n_split split  --i18n ../../web/src/i18n --out DIR      # a new tree
python3 -B -m flh_workbooks.i18n_split split  --i18n ../../web/src/i18n --in-place     # integration
python3 -B -m flh_workbooks.i18n_split verify --original ORIG_DIR --split ../../web/src/i18n
python3 -B -m flh_workbooks.i18n_split parity --i18n ../../web/src/i18n
```

`verify` = same keys, every value's source text byte for byte, each key in its namespace's file, en and
zh-CN with the same keys per namespace, each entry importing and spreading each namespace once.
Tests: `tools/workbooks/tests/test_i18n_split.py` (11; the real-catalog cases skip once the tree is split).
The parser accepts exactly the catalogs' format and refuses anything else (template literals,
concatenation, duplicates, keys without a namespace, a namespace that is not a plain identifier).

## Public demo build (unchanged scope, not larger)

`vite.config.ts`'s demo plugin used `pruneCatalog` on the monoliths. With the split it calls
`inlineCatalogEntry` (new, `src/demo/catalogScope.ts`): the entry pruned to `DEMO_MESSAGE_NAMESPACES`,
with those namespaces' entries written into one object literal and their imports removed — the same
single literal as before, without a module wrapper per namespace. `pruneCatalog` stays (it parses each
namespace module). `CatalogScope.test.ts` gains two tests (kept namespaces, every inlined message equal
to the catalog's; malformed entries refused). These three files are in
`proposals/R6-WB-032-i18n-split-integration.patch` (`vite.config.ts` unassigned; the other two are
demo-refresh's).

## Evidence (real run, NAS, Node 22.23.5; full copy of the lane tree with the split applied)

- `verify`: OK (3,098 keys × 2, 65 namespaces); `parity`: OK.
- `tsc -b --noEmit` OK; vitest **87 files, 853/853** (lane tree before the split: 851; +1 catalogKeys
  test, +1 CatalogScope test); `vite build` OK; demo build OK.
- **Demo bundle (R6-WB-034):** monolith 371,646 B → split 371,646 B (identical size; bytes differ only in
  key order). gzip -9: 107,590 → 107,724 B (**+134 B, +0.12%**) because keys are now grouped by namespace.
  A first version with one module per kept namespace was +242 B raw; inlining removed that. No
  non-demo namespace in either bundle (0 `speaking.` keys).
- Workbench bundle (not a requirement): 1,368,876 → 1,370,306 B JS (+1,430 B, +0.1%), the 65 module
  wrappers. The same inlining could be used for production builds if wanted.

## Readers of the catalog files (must handle the split)

| File | Owner | State |
| --- | --- | --- |
| `scripts/validation/{vocabulary,review_today,review_today_r4,practice_feed}/walkthrough.mjs`, `practice_feed/measure.mjs`, `practice_feed/labels_check.py` | workbooks | **done**: read the entry plus `<locale>/*.ts`; work before and after the split |
| `scripts/validation/learning_day/walkthrough.mjs` | unassigned | same 5-line change needed at integration |
| `scripts/release/integration_candidate.py` (`catalogs` check) | release | must read `<locale>/*.ts` too (NOTES-FOR-release) |
| `web/src/demo/catalogScope.ts`, `CatalogScope.test.ts`, `web/vite.config.ts` | demo-refresh / unassigned | integration patch above |
| AGENTS.md FLH-083 note ("`zh-CN.ts` is typed to exactly the English keys") | owner/release | wording: "each `zh-CN/<ns>.ts`" |

## Merge order (R6-WB-035)

The split touches every lane's i18n lines, so it is **the last change merged in the round**:

1. Merge every other lane's PR (their i18n additions land in the monoliths as usual).
2. On the combined tree: `cp web/src/i18n/en.ts web/src/i18n/zh-CN.ts ORIG/`, then
   `split --in-place`, `verify --original ORIG --split web/src/i18n`, `parity`.
3. `patch -p1 < R6-WB-032-i18n-split-integration.patch`; update the two unowned readers above.
4. `npm run typecheck && npm test && npm run build`, the demo build, and compare its JS size with the
   pre-split demo build (must not be larger raw).
5. Commit the split as its own commit (generated: review by `verify`, not by reading 130 files).

Undo before merge: drop the commit. After merge: the monoliths can be rebuilt by concatenating the
namespace files in entry order (not automated; say if wanted).
