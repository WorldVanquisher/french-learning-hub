// Namespace "unit" (zh-CN): every key starts with "unit.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/unit";

export const messages: Record<keyof typeof en, string> = {
  "unit.candidateTitle": "候选 #{id} · {kind}",
  "unit.state.historical": "历史版本",
  "unit.state.checking": "正在检查…",
  "unit.state.unknown": "审阅状态未知",
  "unit.state.awaiting": "待审阅",
  "unit.state.filed": "已归入概念 #{id}",
  "unit.state.decided": "无需审阅",
  "unit.unit": "单元",
  "unit.canonical": "规范形式",
  "unit.statement": "陈述",
  "unit.example": "例句",
  "unit.confidence": "置信度",
  "unit.kind": "类型",
  "unit.admission": "收录状态",
  "unit.admission.override": "{state}（人工覆盖：{decision}）",
  "unit.admission.machine": "{state}（机器判定：{reason}）",
};
