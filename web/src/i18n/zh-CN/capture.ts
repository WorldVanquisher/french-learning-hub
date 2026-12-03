// Namespace "capture" (zh-CN): every key starts with "capture.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/capture";

export const messages: Record<keyof typeof en, string> = {
  // Capture import
  "capture.openImported": "打开已导入的记录 #{id}",
  "capture.openExisting": "打开已有的记录 #{id}",
  "capture.readFailed": "无法读取 {file}：{error}",
  "capture.notJson": "这不是有效的 JSON，因此未发送任何内容：{error}",
  "capture.imported.withAnalysis": "已将捕获 {capture} 导入为新记录 #{record}，并附带导入的分析 #{analysis}（未审阅）。{open}",
  "capture.imported.withoutAnalysis": "已将捕获 {capture} 导入为新记录 #{record}，不含分析。{open}",
  "capture.alreadyImported": "已导入：内容相同的捕获 {capture} 即记录 #{record}。未存储任何新内容。{open}",
  "capture.noResponse": "未收到响应，因此该捕获可能已存储，也可能未存储。重新导入完全相同的文档是安全的：服务器会返回已有记录。",
  "capture.noResponse.checkable": "未收到响应，因此该捕获可能已存储，也可能未存储。再次导入前请先检查其状态。重新导入完全相同的文档是安全的：服务器会返回已有记录。",
  "capture.conflict": "冲突（{status}）：{message}。未作任何更改。新的学习交互需要新的 capture_id；请通过反馈更正解释，而不是重新导入。",
  "capture.serverError": "服务器报告错误，未确认导入（{status}）：{message}。",
  "capture.rejected": "服务器拒绝了此捕获，因此未存储任何内容 {error}。",
  "capture.conflictExisting": "冲突（{status}）：{message}。未作任何更改。已有的捕获 {capture} 即记录 #{record}。新的学习交互需要新的 capture_id；请改为通过反馈更正解释。{open}",
  "capture.stored": "已存储：捕获 {capture} 即记录 #{record}。{open}",
  "capture.notStored": "未存储：服务器上不存在捕获 {capture}。您可以再次导入。",
  "capture.checkFailed": "状态检查也失败了 {error}。导入仍未确认。",
  "capture.title": "导入学习捕获",
  "capture.hint": "粘贴或加载一个 {schema} JSON 文档。它会原样发送给服务器，由服务器校验。导入不会调用任何 AI。再次导入相同内容会返回已有记录；在已有 capture_id 下提交不同内容会被拒绝。",
  "capture.jsonLabel": "捕获 JSON",
  "capture.loadFile": "从文件加载",
  "capture.importing": "正在导入…",
  "capture.import": "导入捕获",
  "capture.checking": "正在检查…",
  "capture.checkStatus": "检查导入状态",
};
