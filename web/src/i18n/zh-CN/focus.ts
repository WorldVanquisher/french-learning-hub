// Namespace "focus" (zh-CN): every key starts with "focus.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/focus";

export const messages: Record<keyof typeof en, string> = {
  "focus.context": "记录上下文",
  "focus.back": "← 返回记录 #{id}",
};
