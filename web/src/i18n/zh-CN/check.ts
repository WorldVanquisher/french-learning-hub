// Namespace "check" (zh-CN): every key starts with "check.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/check";

export const messages: Record<keyof typeof en, string> = {
  "check.receiptCommitted": "此请求已提交事件 #{event}。这个历史结果与当前权威是分开的。",
  "check.receiptMismatch": "回执与已保存的操作不匹配。",
  "check.receiptUnknown": "回执未知。原始请求仍可能提交；只能使用其已保存的键和载荷重试。",
  "check.same.found": "该单元的当前 SAME 成员关系是概念 #{id}（链接 #{link}）。",
  "check.same.otherConcept": "该单元的当前 SAME 成员关系是概念 #{id}，而不是 #{wanted}。",
  "check.same.none": "该单元没有当前 SAME 成员关系。",
  "check.new.exists": "存在具有此身份的概念 #{id}。",
  "check.new.missing": "不存在具有此身份的概念。",
  "check.new.matches": "该单元现在属于概念 #{id}（“{target}”），与起草的身份一致。",
  "check.new.differs": "该单元现在属于概念 #{id}（“{target}”），其身份与草稿不同。",
  "check.relation.found": "已存储此单元新的 {relation} 事件 #{event}。",
  "check.relation.missing": "没有比发送前更新的 {relation} 事件被存储。",
  "check.distinct.found": "已存储新的 DISTINCT 事件 #{event}。",
  "check.distinct.missing": "没有比发送前更新的 DISTINCT 事件被存储。",
  "check.invalid.found": "该单元为 INVALID（判断 #{judgment}）。",
  "check.invalid.missing": "该单元不是 INVALID。",
};
