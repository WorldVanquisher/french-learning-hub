// Namespace "explanationLanguage" (zh-CN): every key starts with "explanationLanguage.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/explanationLanguage";

export const messages: Record<keyof typeof en, string> = {
  // Explanation languages (FLH-095)
  "explanationLanguage.label": "说明语言",
  "explanationLanguage.both": "两种已存储语言",
  "explanationLanguage.notSaved": "无法在此浏览器中保存说明语言选择；它在页面重新加载前有效。",
};
