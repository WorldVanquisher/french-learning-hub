// Namespace "nav" (zh-CN): every key starts with "nav.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/nav";

export const messages: Record<keyof typeof en, string> = {
  "nav.label": "工作台视图",
  "nav.records": "学习记录",
  "nav.library": "知识库",
  "nav.review": "概念审阅",
  "nav.inspector": "标注检查器",
  "nav.experiments": "实验面板",
  "nav.listening": "听力",
  "nav.reading": "阅读",
  "nav.writing": "写作",
  "nav.speaking": "口语",
  "nav.today": "今日复习",
  "nav.notebook": "错题本",
  "nav.home": "主页",
  "nav.exam": "模拟考试",
};
