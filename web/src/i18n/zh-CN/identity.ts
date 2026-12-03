// Namespace "identity" (zh-CN): every key starts with "identity.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/identity";

export const messages: Record<keyof typeof en, string> = {
  "identity.featureKey": "特征键 {index}",
  "identity.key": "键",
  "identity.featureValue": "特征值 {index}",
  "identity.value": "值",
  "identity.removeFeature": "移除特征 {index}",
  "identity.addFeature": "+ 添加特征",
  "identity.hint": "在计算身份签名之前，服务器会对字段进行规范化（转为小写、合并空白）。",
};
