// Namespace "sections" (zh-CN): every key starts with "sections.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/sections";

export const messages: Record<keyof typeof en, string> = {
  "sections.side.mine": "我做错的地方",
  "sections.side.authored": "编写的参考答案（作者编写，未经审核）",
  "sections.side.generated": "来自 {generator} 的系统建议（没有人审核过）",
  "sections.side.unknownGenerator": "未记录的生成来源",
  "sections.source.missing": "这条记录保存的来源已无法读取（{type} #{record}，第 {n} 项）。你的记录没有变化；不会用猜测来代替它。",
  "sections.source.unusable": "这条记录保存的来源已无法给出该题目（{type} #{record}，第 {n} 项）。你的记录没有变化；不会用猜测来代替它。",
  "sections.source.newer": "来源现在已有第 {version} 版。这个条目按保存时的样子显示。",
  "sections.source.newerRevision": "这份脚本现在已有第 {version} 版。这个条目按保存时的样子显示。",
  "sections.retry.leftOut.one": "有 {count} 个已标记条目被排除：它的来源已无法读取。",
  "sections.retry.leftOut.other": "有 {count} 个已标记条目被排除：它们的来源已无法读取。",
  "sections.origin.reading": "从错题本打开：练习 #{exercise} 的第 {n} 题（文章第 {version} 版）。",
  "sections.origin.listening": "从错题本打开：练习 #{exercise} 的第 {n} 题（转写稿第 {version} 版）。",
  "sections.origin.script": "从错题本打开：第 {version} 版的第 {n} 题。",
  "sections.origin.shown": "第 {n} 题已在下方标出。",
  "sections.origin.newer": "这节课现在显示第 {version} 版，所以这里没有显示那道题；保存的条目在错题本中按原样保留。",
  "sections.origin.newerRevision": "这节课现在显示第 {version} 版，所以这里没有显示那道题；保存的条目在错题本中按原样保留。",
  "sections.origin.elsewhere": "现在显示的不是那份练习；保存的条目在错题本中按原样保留。",
};
