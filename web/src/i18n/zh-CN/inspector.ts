// Namespace "inspector" (zh-CN): every key starts with "inspector.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/inspector";

export const messages: Record<keyof typeof en, string> = {
  "inspector.source": "来源：",
  "inspector.event": "事件 #{id}",
  "inspector.resolver": "解析器：{version}",
  "inspector.unit": "单元 #{id}",
  "inspector.corrupt": "有效快照已损坏：单元 ID {snapshot} 与单元 #{id} 不匹配。",
  "inspector.noSame": "没有 CURRENT SAME 成员关系。",
  "inspector.distinct": "有效 DISTINCT",
  "inspector.relations": "有效关系",
  "inspector.invalidProvenance": "INVALID 来源",
  "inspector.loading": "正在加载有效标注…",
  "inspector.failed": "无法加载有效标注：{message}",
  "inspector.notice": "M11-A 有效标注状态的只读视图。此页面不会创建或更改标注权威。",
  "inspector.catalogLoading": "正在加载概念目录…",
  "inspector.catalogFailed": "无法加载概念目录：{message}。引用的概念按 ID 显示。",
  "inspector.filters": "检查器筛选",
  "inspector.statusFilter": "标注状态",
  "inspector.filter.resolved": "已归入",
  "inspector.filter.unresolved": "未归入",
  "inspector.filter.invalid": "无效",
  "inspector.sourceFilter": "CURRENT SAME 来源",
  "inspector.filter.human": "人工",
  "inspector.filter.automatic": "自动",
  "inspector.empty": "当前提取中不存在 KnowledgeUnit。",
  "inspector.noMatch": "没有有效标注符合这些筛选条件。",
};
