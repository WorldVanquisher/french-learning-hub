// Namespace "theme" (zh-CN): every key starts with "theme.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/theme";

export const messages: Record<keyof typeof en, string> = {
  "theme.label": "主题",
  "theme.standard": "标准",
  "theme.endfield": "Endfield 预览",
  "theme.notSaved": "无法在这台设备上保存主题选择；在刷新页面之前有效。",
};
