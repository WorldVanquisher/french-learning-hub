// Namespace "currency" (zh-CN): every key starts with "currency.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/currency";

export const messages: Record<keyof typeof en, string> = {
  "currency.region": "单元时效",
  "currency.none": "该记录没有当前提取（{mode}选择），因此此单元不可审阅，也不提供概念支持。其已存储的标签仅供参考。",
  "currency.historical": "历史单元。",
  "currency.historical.detail": "它属于提取 #{unitExtraction}，而这不是该记录的当前提取（#{current}，{mode}选择）。其已存储的标签仅供参考；在其他版本为当前提取期间，它不可审阅，也不提供概念支持。",
  "currency.current": "此单元属于该记录的当前提取（{mode}选择）。",
  "currency.changed": "自记录显示以来当前提取已更改；请返回记录并重新加载。",
  "currency.unresolved": "它没有当前 SAME 成员关系，也不是 INVALID。",
  "currency.openReview": "在概念审阅中打开单元 #{id}",
  "currency.notAwaiting": "它为{status}状态，因此不在等待审阅。",
};
