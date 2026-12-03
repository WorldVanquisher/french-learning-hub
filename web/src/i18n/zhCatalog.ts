// Where the 简体中文 catalog comes from (R6-I18N-006). This is the default source:
// the catalog is part of the bundle and ready before the first render, as it
// always was. The workbench and every test use it.
//
// A public demo build (VITE_FLH_PUBLIC_DEMO=1) resolves this module, when
// imported by ./index.tsx, to ./zhCatalog.onDemand.ts instead (vite.config.ts),
// so the Chinese messages become their own chunk, requested only when 简体中文 is
// needed (docs/plans/R6-I18N-CATALOG-ON-DEMAND.md).
import type { MessageKey } from "./en";
import { zhCN } from "./zh-CN";

export interface CatalogSource {
  // The catalog when it is already in the bundle; null when it must be loaded.
  readonly ready: Record<MessageKey, string> | null;
  // Fetches the catalog. Called again after a failure only on an explicit choice.
  readonly load: () => Promise<Record<MessageKey, string>>;
}

export const zhCatalog: CatalogSource = { ready: zhCN, load: () => Promise.resolve(zhCN) };
