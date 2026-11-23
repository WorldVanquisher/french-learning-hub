// Namespace "refresh" (zh-CN): every key starts with "refresh.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/refresh";

export const messages: Record<keyof typeof en, string> = {
  "refresh.refreshing": "正在从服务器重新读取{what}…",
  "refresh.refreshed": "已从服务器重新读取{what}。",
  "refresh.failed": "无法从服务器重新读取{what}（{message}）。显示的内容可能已过时；请在再次操作前重新加载。",
};
