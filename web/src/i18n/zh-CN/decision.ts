// Namespace "decision" (zh-CN): every key starts with "decision.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/decision";

export const messages: Record<keyof typeof en, string> = {
  // Concept Review decisions
  "decision.label.same": "SAME → 概念 #{id}",
  "decision.label.reassign": "REASSIGN SAME → 概念 #{id}",
  "decision.label.new": "NEW CONCEPT “{target}”",
  "decision.label.newSame": "NEW CONCEPT “{target}”（含 SAME）",
  "decision.label.relation": "{relation} → 概念 #{id}",
  "decision.label.distinct": "DISTINCT（区别于概念 #{id}）",
  "decision.label.invalid": "INVALID",
  "decision.risk.keyed": "重试使用已保存的键和载荷；服务器最多追加一次。回执未知并不表示已取消。",
  "decision.risk.append": "此决定的每次提交都会追加一个新事件，因此在第一次已存储后再次发送会被记录两次。",
  "decision.risk.new": "如果第一次请求已创建了该概念，服务器会拒绝完全相同的第二次请求，但该单元可能已经属于它。",
  "decision.risk.same": "如果第一次请求已存储，该单元已经属于该概念；服务器会拒绝或重复相同的成员关系。",
  "decision.risk.invalid": "如果第一次请求已存储，该单元已是 INVALID；服务器不会重复记录。",
  "decision.sent.same": "已记录 SAME → 概念 #{id}。",
  "decision.sent.newSame": "已创建概念 #{id} 并建立 SAME。",
  "decision.sent.new": "已创建概念 #{id}（成员关系未改变；如需移动请使用 REASSIGN）。",
  "decision.sent.relationKeyed": "已为概念 #{id} 记录 {relation} 事件 #{event}（历史请求结果；当前权威另行刷新）。",
  "decision.sent.relation": "已记录 {relation} → 概念 #{id}。",
  "decision.sent.distinctKeyed": "已为概念 #{id} 记录 DISTINCT 事件 #{event}（历史请求结果；当前权威另行刷新）。",
  "decision.sent.distinct": "已记录 DISTINCT：该单元不是概念 #{id}。请选择其他概念、创建 NEW 概念，或标记为 INVALID。",
  "decision.sent.invalid": "已将该单元标记为 INVALID：已从审阅队列中移除。",
};
