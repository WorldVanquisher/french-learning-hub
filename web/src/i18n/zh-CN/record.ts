// Namespace "record" (zh-CN): every key starts with "record.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/record";

export const messages: Record<keyof typeof en, string> = {
  // Record detail
  "record.back": "← 返回记录列表",
  "record.heading": "记录 #{id}",
  "record.original": "原始输入与上下文",
  "record.evidence": "来源证据",
  "record.originalLoading": "正在加载原始记录…",
  "record.originalFailed": "无法加载原始记录：{message}",
  "record.originalInput": "原始输入",
  "record.originalContext": "原始上下文",
  "record.noContext": "（未记录上下文）",
  "record.created": "创建时间",
  "record.analyses": "分析版本",
  "record.analysesLoading": "正在加载分析版本…",
  "record.analysesFailed": "无法加载分析版本：{message}",
  "record.noAnalysis": "没有分析。",
  "record.noAnalysis.detail": "此记录尚未分析，因此没有可显示的解释。",
  "record.analysesHint": "分析是不可变的版本。记录状态反映最新版本；选择其他版本只会改变此处显示的内容。",
  "record.version": "v{version}",
  "record.versionLatest": "v{version}（最新）",
  "record.selectedAnalysis": "所选分析",
  "record.analysisHeading": "分析 v{version}",
  "record.analyzer": "分析器",
  "record.confidence": "置信度",
  "record.uncertainty": "不确定性",
  "record.noneStated": "（未说明）",
  "record.evidenceMeta": "学习者的原话（记录 #{id}），按原样保存，从不改写。",
  "record.explanation": "说明",
  "record.analysesPurpose": "分析描述并归类你的问题。它不会生成知识陈述；提取才会。",
};
