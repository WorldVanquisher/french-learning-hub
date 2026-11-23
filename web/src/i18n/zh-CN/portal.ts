// Namespace "portal" (zh-CN): every key starts with "portal.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/portal";

export const messages: Record<keyof typeof en, string> = {
  "portal.kicker": "私人工作区 · 入口预览",
  "portal.title": "把你的法语问题变成可以练习的规则",
  "portal.lead": "FLH 按原样保存你写下的每个问题，与你一起核对机器的分析，并把发现的规则归入概念，每条规则都链接到它来自的问题。",
  "portal.steps.label": "工作方式",
  "portal.step1": "导入你已在别处讨论过的问题。",
  "portal.step2": "核对分析：接受、更正或拒绝。",
  "portal.step3": "把提取出的规则归入概念，并保留其来源。",
  "portal.step4": "练习：重练你的错误，复习今天的内容。",
  "portal.entry.heading": "进入私人工作区",
  "portal.entry.state": "未登录：FLH 没有账户。私人工作区只为一位学习者服务，只能在运行其服务器的机器上打开。",
  "portal.entry.enter": "打开私人工作区",
  "portal.entry.checking": "正在检查本地 FLH 服务器是否就绪…",
  "portal.entry.unavailable": "本地 FLH 服务器尚未就绪，因此没有打开工作区。没有发送或保存任何内容。",
  "portal.entry.status": "它返回的状态为 {status}。",
  "portal.entry.timeout": "它在 5 秒内没有响应。",
  "portal.entry.noAnswer": "无法连接到它。",
  "portal.demo.heading": "无需账户试用 FLH",
  "portal.demo.body": "公开演示是只读的，只使用合成示例：没有学习者的记录，无需登录，你在那里的任何操作都不会被保存。",
  "portal.demo.link": "打开公开演示（{host}）",
  "portal.demo.unset": "此构建没有公开演示地址；地址在部署演示时设置。",
  "portal.note": "预览：此入口页面只由你的私人服务器提供，不显示任何学习记录。",
};
