// Namespace "outcome" (zh-CN): every key starts with "outcome.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/outcome";

export const messages: Record<keyof typeof en, string> = {
  // Explicit write controls
  "outcome.unknown": "结果未知。",
};
