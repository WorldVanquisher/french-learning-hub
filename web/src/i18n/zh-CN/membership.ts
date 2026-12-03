// Namespace "membership" (zh-CN): every key starts with "membership.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/membership";

export const messages: Record<keyof typeof en, string> = {
  // Concept Review panels
  "membership.title": "当前成员关系",
  "membership.none": "没有当前 SAME 成员关系。",
  "membership.none.detail": "此单元目前不属于任何概念——它尚未归入（或已被显式标记为无效）。",
  "membership.authority": "当前成员关系（权威）",
  "membership.conceptId": "概念 ID",
  "membership.linkId": "生效链接 ID",
  "membership.updatedAt": "更新时间",
  "membership.hint": "读取自当前成员关系投影，而不是从下方事件历史推断。",
};
