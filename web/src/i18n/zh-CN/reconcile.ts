// Namespace "reconcile" (zh-CN): every key starts with "reconcile.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/reconcile";

export const messages: Record<keyof typeof en, string> = {
  "reconcile.region": "未知的决定结果",
  "reconcile.checking": "正在服务器上检查单元 #{id} 的 {label}…",
  "reconcile.found": "已在服务器上找到：{text} {label} 已存储。",
  "reconcile.unknown": "{label} 的结果仍未知",
  "reconcile.savedOperation": "已保存的操作 {key}。修改选择不会改变这个已保存的载荷。",
  "reconcile.checkReceipt": "检查回执",
  "reconcile.retrySaved": "重试已保存的操作",
  "reconcile.retryWaits": "重试会等到重新检查浏览器存储之后；检查回执不会发送任何内容。",
  "reconcile.checkFailed": "无法在服务器上检查 {label}：{text}",
  "reconcile.notVisible": "服务器上尚不可见：{text} 原始请求可能仍在服务器上处理，也可能从未到达。它没有被再次发送。",
  "reconcile.allowed": "尽管 {label} 的结果仍未知，您已允许单元 #{id} 的另一个决定。",
  "reconcile.waiting": "单元 #{id} 的决定会等待，直到检查找到它，或您允许另一个决定。",
  "reconcile.checkAgain": "再次检查",
  "reconcile.allow": "允许单元 #{id} 的另一个决定",
  "reconcile.allow.confirm": "允许另一个决定",
  "reconcile.allow.explain": "较早的请求以后仍可能被存储。{risk} 如有可能，请先再次检查。在您自己选择决定之前，不会发送任何内容。",
};
