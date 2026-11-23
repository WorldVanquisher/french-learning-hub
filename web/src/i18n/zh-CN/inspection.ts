// Namespace "inspection" (zh-CN): every key starts with "inspection.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/inspection";

export const messages: Record<keyof typeof en, string> = {
  // Unit inspection and Annotation Inspector
  "inspection.heading": "记录 #{record} 中的单元 #{unit}",
  "inspection.hint": "打开此视图不会记录任何内容。只有下方显式且经确认的更正才会写入。",
  "inspection.loading": "正在加载该单元的标注…",
  "inspection.notFound": "服务器上找不到单元 #{id}。请返回记录并重新加载其提取。",
  "inspection.failed": "无法加载单元 #{id}：{message}",
};
