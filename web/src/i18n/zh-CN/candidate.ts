// Namespace "candidate" (zh-CN): every key starts with "candidate.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/candidate";

export const messages: Record<keyof typeof en, string> = {
  "candidate.heading": "概念 {id}",
  "candidate.lifecycleSupport": "生命周期 / 支持",
  "candidate.preferredUnit": "首选单元",
  "candidate.selected": "已选择",
  "candidate.select": "选择此概念",
};
