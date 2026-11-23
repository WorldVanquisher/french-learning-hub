// The public demo's 简体中文 catalog source (R6-I18N-006): nothing is bundled into
// the entry script; the catalog is a separate chunk loaded on the first need.
// vite.config.ts substitutes this module for ./zhCatalog in demo builds only.
import type { CatalogSource } from "./zhCatalog";

export const zhCatalog: CatalogSource = {
  ready: null,
  load: () => import("./zh-CN").then((m) => m.zhCN),
};
