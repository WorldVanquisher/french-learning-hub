// Namespace "week" (zh-CN): every key starts with "week.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/week";

export const messages: Record<keyof typeof en, string> = {
  "week.region": "本周",
  "week.loading": "正在加载本周…",
  "week.unavailable": "本周概要不可用：{message}",
  "week.heading": "本周：{from} 至 {to}",
  "week.zone": "日期按你的时区（{zone}）计算，与今日复习使用的日期相同。计数来自你已保存的内容；不打分。",
  "week.caption": "{zone} 的每日操作",
  "week.col.day": "日期",
  "week.col.production": "产出练习",
  "week.col.reviewed": "已复习",
  "week.col.corrections": "你的修改",
  "week.col.feedback": "收到的反馈",
  "week.def.production": "你确认了转写稿的一次口语录音，或一份写作初稿。",
  "week.def.reviewed": "你在揭晓答案后保存的错题，或你标记为完成的错题记录。",
  "week.def.corrections": "你自己的修改：你改正的转写稿版本，或写作的后续稿。",
  "week.def.feedback": "由反馈服务撰写的报告，与你自己的修改分开计算。",
  "week.totals": "本周：产出练习 {production} 次（涉及 {exercises} 个练习）· 已复习 {reviewed} 项 · 你的修改 {corrections} 处 · 收到反馈 {feedback} 份 · 有活动的天数 {active}/7。",
  "week.sparse": "活动太少，不显示百分比（计入的操作少于 {min} 次）：只显示次数。",
  "week.share": "产出练习占你计入的 {total} 次操作的 {share}%。",
  "week.duplicates.one": "同一项目在同一天重复保存了 {count} 次，只计一次。",
  "week.duplicates.other": "同一项目在同一天重复保存了 {count} 次，只计一次。",
  "week.corrections.heading": "你本周的修改",
  "week.corrections.none": "本周没有你自己的修改。",
  "week.corrections.speakingMachine": "口语 · {title}：第 {take} 次录音的第 {version} 版改正了机器转写稿（{day}）。",
  "week.corrections.speaking": "口语 · {title}：第 {take} 次录音的第 {version} 版改正了第 {prior} 版（{day}）。",
  "week.corrections.writing": "写作 · {title}：第 {version} 稿修订了第 {prior} 稿（{day}）。",
  "week.corrections.openTake": "打开第 {take} 次录音的第 {version} 版",
  "week.corrections.openDraft": "打开第 {version} 稿",
};
