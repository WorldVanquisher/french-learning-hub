// Namespace "language" (zh-CN): every key starts with "language.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/language";

export const messages: Record<keyof typeof en, string> = {
  "language.label": "语言",
  "language.notSaved": "此浏览器无法保存语言选择；在重新加载页面前仍会生效。",
  "language.loading": "正在加载{language}…",
  "language.loadFailed": "无法加载{language}。请检查网络后重新选择。",
};
