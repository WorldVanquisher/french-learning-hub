// Namespace "explanationText" (zh-CN): every key starts with "explanationText.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/explanationText";

export const messages: Record<keyof typeof en, string> = {
  "explanationText.notRecorded": "未记录语言",
  "explanationText.missing.explanation.en": "此版本未存储英文说明。",
  "explanationText.missing.explanation.zh": "此版本未存储中文说明。",
  "explanationText.missing.statement.en": "此单元未存储英文陈述。",
  "explanationText.missing.statement.zh": "此单元未存储中文陈述。",
  "explanationText.basis.unreviewed": "生成内容，尚未审阅",
  "explanationText.basis.reviewed": "生成内容，已由人工以该语言审阅",
  "explanationText.basis.not_reviewed": "生成内容，未以该语言审阅",
  "explanationText.basis.corrected": "已由人工更正",
  "explanationText.basis.outdated": "生成于另一语言的更正之前，可能已过时",
  "explanationText.basis.unavailable": "未存储",
  "explanationText.unspecifiedCorrection": "更正（未记录语言）",
};
