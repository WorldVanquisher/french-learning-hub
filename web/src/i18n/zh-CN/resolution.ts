// Namespace "resolution" (zh-CN): every key starts with "resolution.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/resolution";

export const messages: Record<keyof typeof en, string> = {
  "resolution.title": "人工决定",
  "resolution.same.current": "SAME（已是当前）",
  "resolution.same.reassign": "REASSIGN SAME → 所选概念",
  "resolution.same.selected": "SAME → 所选概念",
  "resolution.same.reassign.title": "将此单元的当前 SAME 成员关系移到所选概念（ReassignSame）。",
  "resolution.same.title": "将这个未归入的单元以 SAME 归入所选概念。",
  "resolution.new.title": "根据编辑后的身份创建新概念；仅当单元未归入时才同时建立 SAME。",
  "resolution.distinct.title": "记录此单元与所选概念不是同一学习身份（显式负例对）。不会创建或更改 SAME 成员关系；该单元仍可审阅。",
  "resolution.invalid.title": "将此 KnowledgeUnit 标记为概念归并的无效候选。适用于刚未归入的单元，也会清除任何当前 SAME 成员关系。",
  "resolution.hint.selected": "SAME / BROADER / NARROWER / RELATED / DISTINCT 作用于上方所选的概念。",
  "resolution.hint.unselected": "在上方选择一个概念以启用 SAME、关系操作和 DISTINCT，或创建 NEW CONCEPT。",
  "resolution.hint.rules": "BROADER / NARROWER / RELATED 记录非成员关系，DISTINCT 记录显式负例对——这些都不会使单元成为 SAME 成员，且都保持其可审阅。INVALID 不需要选择概念：它将单元本身标记为无效候选（清除任何当前 SAME 成员关系），并将其移出队列。当有决定正在发送、或较早决定的结果仍未知时，所有决定都会等待。",
  "resolution.hint.keyedDisabled": "当浏览器存储无法保存其操作键时，BROADER / NARROWER / RELATED / DISTINCT 被禁用。",
};
