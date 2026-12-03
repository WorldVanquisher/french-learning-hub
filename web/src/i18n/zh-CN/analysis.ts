// Namespace "analysis" (zh-CN): every key starts with "analysis.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/analysis";

export const messages: Record<keyof typeof en, string> = {
  // Analysis request
  "analysis.created": "已使用 {analyzer} 创建分析 v{version}。在有人提供反馈之前，它保持未审阅状态。",
  "analysis.blocked": "在结果未知后重新读取分析版本之前不可用。如果重新读取失败，请使用“重试”，然后检查是否有新版本。",
  "analysis.label": "请求分析",
  "analysis.confirm": "创建新的分析版本",
  "analysis.explain.store": "服务器对此记录的原始输入和上下文运行其配置的分析器，并将结果存为一个新的、不可变的分析版本。随后记录状态跟随新的最新版本，该版本为未审阅状态。较早的版本及其反馈不会改变。",
  "analysis.explain.provider": "默认的本地规则分析器不会进行外部调用。如果服务器配置了外部分析器（{setting}），此请求会调用它，并可能产生费用。请求只发送一次，绝不会自动重试。",
  "analysis.what": "分析版本",
  "analysis.noResponse": "未收到响应，因此可能已创建、也可能未创建新的分析，且可能已调用所配置的分析器。",
  "analysis.rejected": "未存储任何分析（{status}）：{message}。可能已调用所配置的分析器。",
  "analysis.failed": "分析请求失败：{error}",
};
