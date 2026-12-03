// Namespace "unitLinks" (zh-CN): every key starts with "unitLinks.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/unitLinks";

export const messages: Record<keyof typeof en, string> = {
  "unitLinks.historical": "历史单元：在其他版本为当前提取期间不可审阅。",
  "unitLinks.checking": "正在检查审阅状态…",
  "unitLinks.unknown": "审阅状态未知。",
  "unitLinks.awaiting": "等待概念审阅。",
  "unitLinks.notAwaiting": "不在等待审阅（已归入或已标记为 INVALID）。",
  "unitLinks.review": "在概念审阅中审阅单元 #{id}",
  "unitLinks.inspect": "检查单元 #{id}",
  "unitLinks.inspectHistorical": "检查单元 #{id} 的已存储标签",
  "unitLinks.decision.loading": "正在读取这个单元归入的位置…",
  "unitLinks.decision.failed": "无法读取这个单元归入的位置：{message}",
  "unitLinks.decision.filed": "已归入概念 #{concept}（CURRENT SAME，事件 #{link}，{source}）。",
  "unitLinks.decision.filedHistory": "之后的更正可以移动它；那时这个决定会作为历史保留。",
  "unitLinks.decision.invalid": "已标记为 INVALID：未归入任何概念。",
  "unitLinks.openConcept": "在知识库中打开概念 #{id}",
};
