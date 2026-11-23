// Namespace "status" (zh-CN): every key starts with "status.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/status";

export const messages: Record<keyof typeof en, string> = {
  // Status display labels
  "status.unanalyzed": "未分析",
  "status.unreviewed": "未审阅",
  "status.accepted": "已接受",
  "status.corrected": "已更正",
  "status.rejected": "已拒绝",
  "status.superseded": "已被取代",
  "status.active": "活跃",
  "status.orphaned": "无支持",
  "status.retired": "已停用",
  "status.normal": "正常",
  "status.supported": "有支持",
  "status.resolved": "已归入",
  "status.unresolved": "未归入",
  "status.invalid": "无效",
  "status.restored": "已恢复",
  "status.suppressed": "已隐藏",
  "status.needs_review": "待审阅",
  "status.automatic": "自动",
  "status.pinned": "已固定",
  "status.evaluated": "已评估",
  "status.blocked_invalid_dataset": "因数据集无效而受阻",
  "status.unavailable": "不可用",
  "status.published": "已发布",
  "status.verified_unchanged": "已验证无变化",
  "status.failed": "失败",
  "status.interrupted": "已中断",
  "status.sources_changed": "来源已变更",
};
