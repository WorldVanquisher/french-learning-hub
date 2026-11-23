// Namespace "provenance" (zh-CN): every key starts with "provenance.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/provenance";

export const messages: Record<keyof typeof en, string> = {
  "provenance.noFeedback": "无反馈",
};
