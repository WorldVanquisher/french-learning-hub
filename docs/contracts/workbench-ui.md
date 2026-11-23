# Workbench localization and theme

Contract for English/简体中文 UI catalogs and the opt-in Endfield theme.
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
