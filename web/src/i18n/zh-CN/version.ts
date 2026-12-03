// Namespace "version" (zh-CN): every key starts with "version.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/version";

export const messages: Record<keyof typeof en, string> = {
  // Analysis versions
  "version.latestTag": "（最新版本）",
  "version.historicalTag": "（历史版本；最新为 v{latest}）",
};
