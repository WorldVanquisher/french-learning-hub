// 简体中文 UI messages. The type requires exactly the English keys (missing or
// extra keys fail the typecheck); i18n.test.ts also checks that every message
// keeps the English {placeholders}. The decision vocabulary (SAME, NEW CONCEPT,
// BROADER, NARROWER, RELATED, DISTINCT, INVALID, RESTORE, REASSIGN, CURRENT SAME)
// stays in English because it names stored decisions. Chinese has no grammatical
// plural, so .one and .other read the same.
import type { MessageKey } from "./en";

export const zhCN: Record<MessageKey, string> = {
  // Shell and navigation
  "app.documentTitleSection": "{section} — French Learning Hub",
  "app.newerVersion.workbench": "服务器上已有更新版本的工作台。刷新后即可使用。刷新会丢弃此页面仅保存在内存中的内容，例如未保存的草稿和录音。",
  "nav.label": "工作台视图",
  "nav.records": "学习记录",
  "ws.brand.private": "私人工作区",
  "ws.group.start": "开始",
  "portal.kicker": "私人工作区 · 入口预览",
  "portal.title": "把你的法语问题变成可以练习的规则",
  "language.label": "语言",
  "language.notSaved": "此浏览器无法保存语言选择；在重新加载页面前仍会生效。",
  // Status display labels
  "status.unanalyzed": "未分析",
  "status.unreviewed": "未审阅",
  // Shared controls
  "common.retry": "重试",
  "common.tryAgain": "再试一次",
  // Explicit write controls
  "outcome.unknown": "结果未知。",
  "refresh.refreshing": "正在从服务器重新读取{what}…",
  "refresh.refreshed": "已从服务器重新读取{what}。",
  "action.open": "{label}…",
  "action.waiting": "{label} — 正在等待服务器…",
  // Analysis request
  "analysis.created": "已使用 {analyzer} 创建分析 v{version}。在有人提供反馈之前，它保持未审阅状态。",
  "analysis.blocked": "在结果未知后重新读取分析版本之前不可用。如果重新读取失败，请使用“重试”，然后检查是否有新版本。",
  // Capture import
  "capture.openImported": "打开已导入的记录 #{id}",
  "capture.openExisting": "打开已有的记录 #{id}",
  "intake.title": "添加学习问题",
  "intake.modes": "添加方式",
  // Analysis versions
  "version.latestTag": "（最新版本）",
  "version.historicalTag": "（历史版本；最新为 v{latest}）",
  // Feedback
  "feedback.accept": "接受",
  "feedback.accept.help": "存储的解释是正确的。",
  // Record detail
  "record.back": "← 返回记录列表",
  "records.unsaved.open": "记录 #{id} 有未保存的反馈。现在打开记录 #{next} 会丢弃它。",
  "records.unsaved.close": "记录 #{id} 有未保存的反馈。现在返回列表会丢弃它。",
  "record.heading": "记录 #{id}",
  "effective.loading": "正在加载有效解释…",
  "effective.failed": "无法加载有效解释：{message}",
  "provenance.noFeedback": "无反馈",
  // Knowledge extraction
  "extraction.stored.empty": "已存储提取 v{version}，包含 0 个单元（有效的空结果）。",
  "extraction.stored.one": "已存储提取 v{version}，包含 {count} 个单元。",
  "unit.candidateTitle": "候选 #{id} · {kind}",
  "unit.state.historical": "历史版本",
  "unitLinks.historical": "历史单元：在其他版本为当前提取期间不可审阅。",
  "unitLinks.checking": "正在检查审阅状态…",
  // Learning records
  "records.notice": "打开记录不会进行任何分析、审阅或提取。只有当您在记录详情中显式请求时，才会运行分析和提取。",
  // Concept Review panels
  "membership.title": "当前成员关系",
  "membership.none": "没有当前 SAME 成员关系。",
  "unitCard.title": "知识单元（证据）",
  "unitCard.unitId": "单元 ID",
  "history.title": "归并历史",
  "history.hide": "隐藏",
  "candidate.heading": "概念 {id}",
  "candidate.lifecycleSupport": "生命周期 / 支持",
  "identity.featureKey": "特征键 {index}",
  "identity.key": "键",
  "resolution.title": "人工决定",
  "resolution.same.current": "SAME（已是当前）",
  // Concept Review decisions
  "decision.label.same": "SAME → 概念 #{id}",
  "decision.label.reassign": "REASSIGN SAME → 概念 #{id}",
  "check.receiptCommitted": "此请求已提交事件 #{event}。这个历史结果与当前权威是分开的。",
  "check.receiptMismatch": "回执与已保存的操作不匹配。",
  // Unit corrections
  "correction.none.mismatch": "有效快照与此单元不匹配，因此不提供更正。",
  "correction.none.historical": "历史单元在此处为只读：只对记录当前提取中的单元提供更正。",
  // Concept Review queue
  "review.restoredOperation": "已恢复未解决的操作。请检查其回执，或显式重试已保存的载荷。",
  "review.storage.stillFailing": "浏览器存储仍不可用或无法读取。未发送任何内容；带键的决定（BROADER、NARROWER、RELATED、DISTINCT）保持禁用。请允许站点存储后重新检查。重新加载无法修复无法读取的已保存值。",
  "focus.context": "记录上下文",
  "focus.back": "← 返回记录 #{id}",
  "reconcile.region": "未知的决定结果",
  "reconcile.checking": "正在服务器上检查单元 #{id} 的 {label}…",
  // Unit inspection and Annotation Inspector
  "inspection.heading": "记录 #{record} 中的单元 #{unit}",
  "inspection.hint": "打开此视图不会记录任何内容。只有下方显式且经确认的更正才会写入。",
  "currency.region": "单元时效",
  "currency.none": "该记录没有当前提取（{mode}选择），因此此单元不可审阅，也不提供概念支持。其已存储的标签仅供参考。",
  "inspector.source": "来源：",
  "inspector.event": "事件 #{id}",
  // Experiment Dashboard
  "experiments.valid": "有效",
  "experiments.invalid": "无效",
  // Knowledge Library
  "library.field.target": "标题",
  "library.field.pedagogical_intent": "类型",
  // Public demo
  "demo.documentTitle": "知识库 — 只读公开演示",
  "demo.title": "知识库",
  // Concept content and membership comparison (FLH-093)
  "content.show": "查看概念 #{id} 的内容",
  "content.hide": "收起概念 #{id} 的内容",
  "compare.region": "决定前对比",
  "compare.title": "决定前对比",
  // Explanation languages (FLH-095)
  "explanationLanguage.label": "说明语言",
  "explanationLanguage.both": "两种已存储语言",
  "explanationText.notRecorded": "未记录语言",
  "explanationText.missing.explanation.en": "此版本未存储英文说明。",
  "suggest.select.title": "选择要获取 AI 建议的单元",
  "suggest.select.intro": "选择一小批可审阅的单元。模型只会从一份简短的候选列表中提议已有概念；在你亲自确认某条建议之前，什么都不会改变。",
  // Daily workflow v1.0 RC: record stage, cross-view links
  "stage.region": "记录 #{id} 的阶段",
  "stage.title": "这条记录进行到哪一步",
  // Recall practice (Knowledge Library, private workbench only)
  "practice.entry.heading": "回忆练习",
  "practice.entry.hint": "用这个概念当前支持单元对应的原始问题来练习。题目由你选择，答案在你点击显示之前一直隐藏。不会保存任何内容。",
  "trail.backToListening": "← 返回听力",
  "trail.fromListening": "从听力练习打开。",
  "listening.kind.main_idea": "主旨",
  "listening.kind.detail": "细节",
  "reading.kind.main_idea": "主旨",
  "reading.kind.detail": "细节",
  "writing.loading": "加载中…",
  "writing.back": "← 全部写作任务",
  "today.region": "今日复习",
  "today.heading": "今日复习",
  "notebook.mode.practice": "制作练习",
  "notePractice.region": "从笔记制作练习",
  "notePractice.heading": "从你的笔记制作练习",
  "studio.region": "修订工作室",
  "studio.open": "修订历史（当前：第 {n} 版）",
  "speaking.status.region": "第 {n} 次录音：本页拥有的内容",
  "speaking.status.audioNone": "音频：无（打字录入）。",
  "week.region": "本周",
  "week.loading": "正在加载本周…",
  "portable.region": "可携带的学习记录",
  "portable.open": "导出或检查你的学习记录…",
  "feedPractice.region": "从已批准的概念练习",
  "feedPractice.exit": "← 返回今日复习",
  "notebook.loading": "加载中…",
  // VOC Workbooks (saved vocabulary): one isolated block.
  "vocabulary.region": "我的词汇",
  "vocabulary.heading": "我的词汇",
  "home.heading": "你想练习什么？",
  "home.continue.heading": "从上次的地方继续",
  "sections.side.mine": "我做错的地方",
  "sections.side.authored": "编写的参考答案（由人编写并审核）",
  "exam.loading": "加载中…",
  "exam.failed": "无法加载模拟考试：{message}",
  "theme.label": "主题",
  "theme.standard": "标准",
  // R6 Workbooks: provider failure codes (R6-EXT-046). The raw server message stays as sent.
  "providerFailure.analysis": "未存储任何分析（{status}）。{reason}服务器消息：{message}。可能已调用所配置的分析器。",
  "providerFailure.extraction": "未存储任何提取 {detail}。{reason}没有自动重试；可能已调用提取服务。",
};
