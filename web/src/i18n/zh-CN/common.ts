// Namespace "common" (zh-CN): every key starts with "common.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/common";

export const messages: Record<keyof typeof en, string> = {
  // Shared controls
  "common.retry": "重试",
  "common.operatorHint.summary": "给运行 FLH 的人",
  "common.operatorHint.setting": "服务器设置：{setting}",
  "common.tryAgain": "再试一次",
  "common.cancel": "取消",
  "common.clear": "清除",
  "common.all": "全部",
  "common.yes": "是",
  "common.no": "否",
  "common.unset": "（未设置）",
  "common.none": "（无）",
  "common.unknownVersion": "?",
};
