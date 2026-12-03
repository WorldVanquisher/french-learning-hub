// Namespace "history" (zh-CN): every key starts with "history.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/history";

export const messages: Record<keyof typeof en, string> = {
  "history.title": "归并历史",
  "history.hide": "隐藏",
  "history.show": "显示",
  "history.loading": "正在加载历史…",
  "history.empty": "尚未记录任何归并事件。",
};
