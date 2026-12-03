// Namespace "effective" (zh-CN): every key starts with "effective.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/effective";

export const messages: Record<keyof typeof en, string> = {
  "effective.loading": "正在加载有效解释…",
  "effective.failed": "无法加载有效解释：{message}",
  "effective.title": "有效解释",
  "effective.rejected": "已拒绝的解释。",
  "effective.rejected.detail": "有人拒绝了此分析，因此它没有有效解释。",
  "effective.rejectedCategory": "被拒绝的类别",
  "effective.rejectedExplanation": "被拒绝的说明",
  "effective.category": "类别",
  "effective.explanation": "说明",
  "effective.unreviewed": "未审阅的候选：还没有人接受或更正它。",
  "effective.originalCategory": "原类别",
  "effective.originalExplanation": "原说明",
};
