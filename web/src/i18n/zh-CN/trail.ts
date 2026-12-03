// Namespace "trail" (zh-CN): every key starts with "trail.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/trail";

export const messages: Record<keyof typeof en, string> = {
  "trail.backToListening": "← 返回听力",
  "trail.fromListening": "从听力练习打开。",
  "trail.backToReading": "← 返回阅读",
  "trail.fromReading": "从阅读练习打开。",
  "trail.backToWriting": "← 返回写作",
  "trail.fromWriting": "从写作任务打开。",
  "trail.label": "返回上一个视图",
  "trail.backToRecord": "← 返回记录 #{id}",
  "trail.backToSuggestions": "← 返回 AI 建议",
  "trail.backToLibrary": "← 返回知识库",
  "trail.fromRecord": "从记录 #{id} 打开。",
  "trail.fromSuggestions": "从 AI 建议打开。",
  "trail.fromLibrary": "从知识库打开。",
  "trail.backToSpeaking": "← 返回口语",
  "trail.fromSpeaking": "从口语练习打开。",
  "trail.fromToday": "从今日复习打开。",
  "trail.backToToday": "← 返回今日复习",
  "trail.backToNotebook": "← 返回错题本",
  "trail.fromNotebook": "从错题本打开。",
  "trail.backToRecords": "← 返回学习记录",
  "trail.fromRecordSource": "从学习记录的来源打开。",
  "trail.backToExam": "← 返回模拟考试",
  "trail.fromExam": "从模拟考试打开。",
};
