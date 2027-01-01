// Namespace "ws" (zh-CN): every key starts with "ws.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/ws";

export const messages: Record<keyof typeof en, string> = {
  "ws.brand.private": "私人工作区",
  "ws.group.start": "开始",
  "ws.group.knowledge": "记录与知识",
  "ws.group.practice": "练习",
  "ws.group.curation": "整理与研究",
  "ws.settings": "显示设置",
  "ws.settings.toggle": "设置",
  "ws.skip": "跳到本节内容",
};
