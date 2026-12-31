// Namespace "lookup" (zh-CN): every key starts with "lookup.". Click-a-word lookup in a local dictionary
// file (Reading passage, revealed Listening transcript); add keys here and in the other language's file.
import type { messages as en } from "../en/lookup";

export const messages: Record<keyof typeof en, string> = {
  "lookup.region": "查词",
  "lookup.disabled": "还没有设置词典文件，所以这里不能查词。怎么放：docs/DICTIONARY.md。",
  "lookup.unusable": "词典文件用不了：{message}（见 docs/DICTIONARY.md）。",
  "lookup.statusFailed": "无法检查词典：{message}",
  "lookup.hint": "点一下（手机上轻点）一个词，就能在你的本机词典文件里看到释义（共 {entries} 条）。要查短语，先选中它，再按“查选中的文字”。不会向任何地方发送内容。",
  "lookup.input": "要查的词",
  "lookup.button": "查词",
  "lookup.selection": "查选中的文字",
  "lookup.noSelection": "请先在正文里选中一个词或一小段短语。",
  "lookup.searching": "正在查“{word}”…",
  "lookup.result": "{word} 的释义",
  "lookup.notFound": "词典里没有“{word}”。复数、阴性形式和动词变位不会还原成原形；请在输入框里试试原形。",
  "lookup.folded": "忽略重音后找到了“{entry}”。",
  "lookup.elision": "显示的是“{entry}”，即“{word}”里撇号后面的词。",
  "lookup.failed": "查词失败：{message}",
  "lookup.close": "关闭",
};
