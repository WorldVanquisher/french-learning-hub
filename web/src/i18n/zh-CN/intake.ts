// Namespace "intake" (zh-CN): every key starts with "intake.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/intake";

export const messages: Record<keyof typeof en, string> = {
  "intake.title": "添加学习问题",
  "intake.modes": "添加方式",
  "intake.mode.question": "问题",
  "intake.mode.capture": "Capture JSON",
  "intake.hint": "按您提问时的原样输入或粘贴问题。它会按原文保存，不会进行分析或提取；之后可在记录中请求。",
  "intake.question": "您的问题",
  "intake.context": "问题来源（可选）",
  "intake.save": "保存问题",
  "intake.saving": "正在保存…",
  "intake.resend": "再次发送同一个问题",
  "intake.check": "检查是否已保存",
  "intake.checking": "正在检查…",
  "intake.discard": "不再跟踪之前的尝试",
  "intake.open": "打开已保存的记录 #{id}",
  "intake.saved": "已保存为新记录 #{record}，尚未分析。{open}",
  "intake.alreadySaved": "此问题已保存为记录 #{record}；没有新增任何内容。{open}",
  "intake.foundSaved": "已保存：记录 #{record}。{open}",
  "intake.unknown": "没有收到确认（{error}），问题可能已保存，也可能未保存。您的文本已保留。请检查是否已保存，或再次发送同一个问题：它不会被保存两次。",
  "intake.conflict": "服务器以冲突为由拒绝了此次保存，因此没有存储或覆盖任何内容 {error}。您的文本已保留。",
  "intake.rejected": "服务器拒绝了此问题，因此没有存储任何内容 {error}。您的文本已保留；请修改后再次保存。",
  "intake.notSaved": "未保存。您的文本已保留，现在可以保存。",
  "intake.checkFailed": "检查也失败了（{error}）。问题是否已保存仍不确定。",
  "intake.editedWhileUnknown": "在之前的保存尚未确认时，您修改了文本。请先检查是否已保存，或不再跟踪它；保存修改后的文本可能会产生第二条记录。",
  "intake.discarded": "已不再跟踪之前的尝试。它可能已经保存；再次保存同一问题前，请先在记录中查找。",
};
