# Workbench localization and theme

Contract for English/简体中文 UI catalogs, the opt-in Endfield theme and the workspace shell.
Moved unchanged from `AGENTS.md` (lines 518–531, 535–541 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## FLH-083 UI localization

- `web/src/i18n/` provides English (default on first use, regardless of browser
  locale) and 简体中文 for application text in every workbench view and the public
  demo. An explicit choice is stored in `localStorage` (`flh.ui-locale.v1`);
  unavailable storage or an invalid value means English.
- Translate application text only. Never translate learner content, French
  examples, stored or AI-generated text, Concept identities, human notes, IDs,
  wire values/API fields, provider/retriever/model names, provenance, the
  decision vocabulary (SAME, NEW CONCEPT, BROADER, NARROWER, RELATED, DISTINCT,
  INVALID, RESTORE, CURRENT SAME) or raw server error details. Status values get
  display labels only.
- `zh-CN.ts` is typed to exactly the English keys; `i18n.test.tsx` checks
  placeholder parity. New UI text needs both catalogs, whole-sentence messages
  (no markup in strings, no sentences assembled from fragments), and outcome or
  notice text stored as message references so a language switch re-renders it.

## Workbench theme (Endfield preview, opt-in)

- `web/src/theme.tsx` sets `data-theme="endfield"` on `<html>` only from the
  private workbench's Theme selector (`flh.ui-theme.v1`; anything else or
  unavailable storage = standard, the default). The public demo never sets it.
- `web/src/theme-endfield.css`: every selector starts with
  `:root[data-theme="endfield"]`; no `clip-path` (focus rings stay whole), no
  fonts, images or `url()`; reduced motion turns transitions off. Original CSS
  after hhikr/endfield-ui-skill's notes; never copy game art, logos or fonts.

## Workspace shell (private workbench)

Added after the split (R6-DEM-035 text, placed here by R6-FIN-028 as the agents lane suggested).

- `web/src/workspace.tsx` sets `data-shell="workspace"` on `<html>` only in the
  private `App`; every `web/src/workspace.css` selector starts with
  `:root[data-shell="workspace"]` and the stylesheet travels with the workbench
  module, so the public demo build carries none of it (`DemoBuild.test.ts`).
- Components that place focus after a re-read set `data-focus-managed` to opt
  out of the shell's focus rescue (`ExplicitAction`, `VocabularyBook`).
- `/?portal` is a private, local entry preview: one `GET /api/readyz` on the
  explicit action, then `/#/home`; no accounts. It links the public demo only
  for an https `VITE_FLH_PUBLIC_DEMO_URL`. Never part of the public demo.
