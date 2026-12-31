// Namespace "report" (zh-CN): every key starts with "report.". 内容报错（F22D-001）。
import type { messages as en } from "../en/report";

export const messages: Record<keyof typeof en, string> = {
  "report.open": "报告错误",
  "report.openLabel": "报告错误：{where}",
  "report.heading": "报告错误：{where}",
  "report.category": "错在哪里？",
  "report.cat_wrong_answer": "答案不对",
  "report.cat_ambiguous": "题目有歧义",
  "report.cat_not_in_text": "原文里没有",
  "report.cat_typo": "错字",
  "report.cat_bad_explanation": "解释不对",
  "report.cat_other": "其他",
  "report.note": "用一句话说明（可不填，最多 {max} 字）",
  "report.copy": "复制报告",
  "report.copied": "报告已复制，可以粘贴到你记笔记的地方。",
  "report.manual": "选中并复制这份报告",
  "report.manualHint": "浏览器不允许复制。请选中下面的文字，自己复制。",
  "report.close": "关闭",
  "report.hint": "报告是一段纯文字，由你自己粘贴。不会发送到任何地方，课文也不会被改动。",
  "report.where.passage": "这篇文章",
  "report.where.question": "第 {n} 题",
  "report.where.line": "第 {n} 行",
};
