// Namespace "action" (zh-CN): every key starts with "action.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/action";

export const messages: Record<keyof typeof en, string> = {
  "action.open": "{label}…",
  "action.waiting": "{label} — 正在等待服务器…",
};
