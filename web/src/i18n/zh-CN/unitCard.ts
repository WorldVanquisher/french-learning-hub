// Namespace "unitCard" (zh-CN): every key starts with "unitCard.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/unitCard";

export const messages: Record<keyof typeof en, string> = {
  "unitCard.title": "知识单元（证据）",
  "unitCard.unitId": "单元 ID",
  "unitCard.kind": "类型",
  "unitCard.canonical": "规范形式",
  "unitCard.statement": "陈述",
  "unitCard.example": "例句",
  "unitCard.confidence": "提取置信度",
  "unitCard.identity": "候选概念身份",
  "unitCard.fromRecord": "来自学习记录 #{id}。",
};
