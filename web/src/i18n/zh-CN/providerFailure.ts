// Namespace "providerFailure" (zh-CN): every key starts with "providerFailure.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/providerFailure";

export const messages: Record<keyof typeof en, string> = {
  // R6 Workbooks: provider failure codes (R6-EXT-046). The raw server message stays as sent.
  "providerFailure.analysis": "未存储任何分析（{status}）。{reason}服务器消息：{message}。可能已调用所配置的分析器。",
  "providerFailure.extraction": "未存储任何提取 {detail}。{reason}没有自动重试；可能已调用提取服务。",
  "providerFailure.code.provider_auth_failed": "服务提供方拒绝了凭据：请检查服务器上的 API 密钥设置。",
  "providerFailure.code.provider_billing": "服务提供方账户没有余额，或尚未设置付费。",
  "providerFailure.code.provider_rate_limited": "服务提供方正在限制请求：请稍后再试。",
  "providerFailure.code.provider_model_unavailable": "服务提供方不提供所配置的模型：请检查服务器上的模型设置。",
  "providerFailure.code.provider_request_rejected": "服务提供方拒绝了请求：请检查服务器上的服务提供方设置。",
  "providerFailure.code.provider_workspace_required": "这个服务提供方密钥属于组织，需要指定工作区：请在服务器上设置 ANTHROPIC_WORKSPACE_ID。",
  "providerFailure.code.provider_unavailable": "无法连接服务提供方，或它返回了错误。",
  "providerFailure.code.provider_timeout": "服务提供方没有及时回答。",
  "providerFailure.code.provider_refused": "服务提供方拒绝回答这条输入。",
  "providerFailure.code.invalid_output": "服务提供方的回答没有通过服务器检查，因此没有使用。",
};
