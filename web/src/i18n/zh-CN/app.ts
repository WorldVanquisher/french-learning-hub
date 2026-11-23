// Namespace "app" (zh-CN): every key starts with "app.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/app";

export const messages: Record<keyof typeof en, string> = {
  // Shell and navigation
  "app.documentTitleSection": "{section} — French Learning Hub",
  "app.newerVersion.workbench": "服务器上已有更新版本的工作台。刷新后即可使用。刷新会丢弃此页面仅保存在内存中的内容，例如未保存的草稿和录音。",
  "app.newerVersion.demo": "服务器上已有更新版本的演示。刷新后即可使用。",
  "app.newerVersion.reload": "刷新",
  "app.lazy.loading": "正在加载此部分…",
  "app.lazy.failed": "无法加载此部分。如果工作台刚刚升级，请刷新页面以使用新版本。",
  "app.records.title": "学习记录",
  "app.records.subtitle": "导入学习捕获，浏览学习者撰写的记录，并显式请求分析或提取。解释与资格判定始终由后端负责。",
  "app.library.title": "知识库",
  "app.library.subtitle": "搜索已整理的概念，查看其当前支持情况，并沿证据追溯到原始记录。只读。",
  "app.review.title": "概念审阅",
  "app.review.subtitle": "用于 KnowledgeUnit → KnowledgeConcept 归并的实验性人工标注。每个显式决定都会作为后端数据记录。",
  "app.inspector.title": "有效标注检查器",
  "app.inspector.subtitle": "只读查看当前提取中各单元由后端推导的标注状态。",
  "app.experiments.title": "实验面板",
  "app.experiments.subtitle": "只读查看后端报告中的数据集质量与检索基线对比。",
  "app.unitInspection.title": "单元检查",
  "app.unitInspection.subtitle": "从记录中打开的单个单元，包括它是否属于该记录的当前提取。已审阅的当前单元可以显式更正；历史单元为只读。",
  // Exam Listening Lesson v1 (private workbench only)
  "app.listening.title": "听力",
  "app.listening.subtitle": "用 YouTube 视频和你提供的法语文字稿，或由他人朗读的练习册脚本，做考试式听力练习。先作答，再显示依据。只有“准备练习”和“立即拉取”（或定时拉取）会调用外部服务。",
  "app.reading.title": "阅读",
  "app.reading.subtitle": "用编写好的示例或你保存的法语文章做考试式阅读练习。文章始终可见；答案和依据在你点击显示之前一直隐藏。只有“准备练习”会调用提供方。",
  "app.writing.title": "写作",
  "app.writing.subtitle": "在编写好的任务或你自己的任务上做考试式写作练习。每次保存的草稿都是一个不会被覆盖的版本。只有“请求反馈”会调用提供方，而且只针对你选定的那一个版本。",
  "app.speaking.title": "口语",
  "app.speaking.subtitle": "在编写好的题目上做口语练习。在本浏览器里录一段并回放：录音和收听时不会发送任何内容。只有“发送音频转写”和“请求反馈”会调用提供方，而且只针对你选定的那一段录音或那一个文字稿版本。",
  "app.today.title": "今日复习",
  "app.today.subtitle": "来自练习册和口语练习、你现在可以处理的事项。这里没有排程，也没有评分：一个事项只在需要你处理时列出。",
  "app.notebook.title": "错题本",
  "app.notebook.subtitle": "你从听力、阅读、写作和口语中保存的错误，每一条都链接到它所来自的确切题目。可以标记需要重练的条目并练习；这里不打分，也不会发送给模型。",
  "app.home.title": "学习主页",
  "app.home.subtitle": "七个学习板块集中在这里。每个板块都保留自己的显式保存和复习步骤；这个页面只负责打开它们。",
  "app.exam.title": "模拟考试",
  "app.exam.subtitle": "只使用编写材料组成的限时阅读理解练习。时间和答案都由服务器保存；不会由模型评分，结果也不是官方分数。",
};
