// Namespace "compare" (zh-CN): every key starts with "compare.". Split from the single catalog by
// tools/workbooks i18n_split (R6-WB-032); add keys here and in the other language's file.
import type { messages as en } from "../en/compare";

export const messages: Record<keyof typeof en, string> = {
  "compare.region": "决定前对比",
  "compare.title": "决定前对比",
  "compare.none": "在下方选择一个概念，即可在这个单元旁查看其内容。选择不会记录任何内容。",
  "compare.concept": "已选概念 #{id}",
  "compare.sameMeaning": "SAME 会把这个单元作为又一条证据归入概念 #{id}。单元、其陈述及原始记录都保持不变；不会合并或删除任何内容。",
  "compare.reassignMeaning": "这个单元目前归在概念 #{from} 下。SAME 会把它的归属移到概念 #{to}；之前的决定保留在历史中，不会删除任何单元或记录。",
  "compare.newMeaning": "NEW CONCEPT 则会用下方审阅后的身份新建一个概念；如果这个单元尚未归入任何概念，它会成为新概念的第一个成员。单元本身不会被修改。",
};
