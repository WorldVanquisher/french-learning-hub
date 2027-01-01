# 本机词典：点一个词看释义

在阅读文章里，以及听力课揭示答案后的完整文字稿里，可以点一个词（手机上轻点），
从**你放在自己机器上的词典文件**里看到释义。仓库不带任何词典数据；查词不联网、
不调用模型、也不保存任何东西。

设置 `FLH_DICTIONARY_FILE` 之前功能是关的：没设置时，文章下面只有一句话，说明还没有词典文件，并指向本文。

## 怎么放

1. 自己找一份许可证允许你使用的法语词典数据（许可证请自己核对；有的开放词典要求署名或相同方式共享，
   这只在你再分发时才有关系，自己留着用的文件不涉及）。
2. 转换成下面的格式（几行脚本即可；转换脚本不在本仓库里）。
3. 在进程环境或 `.env` 里指向这个文件：

   ```
   FLH_DICTIONARY_FILE=/仓库之外的路径/fr-dictionary.jsonl
   ```

   用 Docker Compose 时，同一个设置写的是**本机上**的文件（仓库外的绝对路径，`FLH_UID` 能读）。
   `scripts/daily/flh-daily.sh` 会再叠加 `scripts/daily/compose.dictionary.yaml`，把这一个文件以只读方式
   挂到 `/run/flh-dictionary/dictionary.jsonl`，`compose.yaml` 让服务读这个路径。手动运行：
   `docker compose -f compose.yaml -f scripts/daily/compose.dictionary.yaml --env-file SETTINGS up -d`。
   没设这个设置时什么都不挂载，服务什么都不读。路径不存在时 Compose 报错停下（不会自动创建文件）；
   设了但没叠加这一层时，服务照常启动，面板会说词典文件不存在。`flh-daily.sh check`
   会查这个文件在不在、`FLH_UID` 读不读得了；不行就写出是哪个路径。除了 `stop` 和 `logs`，
   `flh-daily.sh` 的其他命令都会先做同样的检查，不通过就拒绝，什么都不停、不启动；服务正在运行时也一样
   （包括 `status`、`backup` 和每天的听力拉取）。

   查词面板最后一行的来源和许可，服务器从词典文件旁边的 `LICENCE.txt` 读。用 Docker Compose 时，
   如果本机上 `FLH_DICTIONARY_FILE` 旁边有 `LICENCE.txt`（就是这个文件名）且 `FLH_UID` 读得了，
   `flh-daily.sh` 会把 `FLH_DICTIONARY_LICENCE` 设成这个路径，并再叠加
   `scripts/daily/compose.dictionary-licence.yaml`，把这一个文件以只读方式挂到
   `/run/flh-dictionary/LICENCE.txt`。没有这个文件时什么都不多挂；`FLH_UID` 读不了时也不挂，
   每条 `flh-daily.sh` 命令会打印一行 `flh-daily: note:`。`check` 和 `status` 会写
   `dictionary licence: LICENCE.txt mounted next to it` 或 `dictionary licence: none mounted`。
   容器记着创建时挂进去的文件：`up` 挂上词典文件或它的 `LICENCE.txt` 以后，把其中一个挪走或删掉，
   Docker 就再也启动不了这个容器。`start`、`restart` 和 `backup` 会先查这一点，不通过就拒绝并写出是哪个文件，
   什么都不停；`up` 会用现在在的文件重新创建服务。
4. 重启服务。启动日志会写 `dictionary: N entries ...`、`dictionary: off ...` 或
   `dictionary: not usable: <原因>`。

文件只在启动时读一次，放进内存。改了文件，重启。

## 文件格式：`dictionary_v1`

UTF-8 文本文件，**每行一个 JSON 对象**：

```
{"word": "rendre", "pos": "verbe", "meanings": ["to give back", "to make (+ adjective)"]}
{"word": "se rendre", "pos": "verbe", "meanings": ["to go (to a place)"]}
{"word": "eau", "pos": "nom", "meanings": ["water"]}
```

| 字段 | 规则 |
| --- | --- |
| `word` | 必填，文本，最多 100 个字符，至少含一个字母或数字；一个词或一个固定短语 |
| `pos` | 选填，文本（词性，原样显示） |
| `meanings` | 必填，1 到 50 条非空文本，原样显示，用你选的语言 |

- 空行、开头的字节顺序标记、Windows 换行都可以。
- 未知字段会被忽略，转换脚本可以多带数据。
- 同一个 `word` 可以出现在多行（按词性或义项分行），按文件顺序显示。
- 每行最多 64 KiB，文件最多 128 MiB。过大或格式有错的文件整个被拒绝，并报第一个错误行的行号；没有任何词条的文件也被拒绝。

## 查词规则

文件里的词和查询的词都先**归一化**：Unicode NFC、转小写、`’` `ʼ` `‘` 当作 `'`、不换行连字符当作 `-`、
连续空格合成一个、去掉两端的标点（引号、逗号、括号、多余的撇号）。这一步保留重音。

然后按顺序，先找到的为准：

1. 整个查询，完全匹配（`match: "exact"`）；
2. 整个查询，忽略重音，并把连字 `œ` `æ` 当作 `oe` `ae`（`accent_folded`）：`paques` 能找到 `Pâques`，`coeur` 能找到 `cœur`；但只要文件里有 `ou`，
   `ou` 就不会找到 `où`，因为第 1 步在前。用了这一步时页面会说明；
3. 只有查询里有撇号时：取最后一个撇号后面的部分，先完全匹配再忽略重音（`after_elision`），
   所以文件里没有 `l'eau` 这个词条时，`l’eau` 显示 `eau`。页面会说明。

连字符不拆开（`peut-être` 算一个词）。

## 词形

只有上面三步都找不到时，**本机的拼写规则**才会试着把这个词读成文件里某个词的变形。规则在本机运行，
不看句子：

| 规则（`rules` 的值） | 例子 |
| --- | --- |
| `plural` | `clés` → `clé`，`journaux` → `journal`，`travaux` → `travail` |
| `feminine`、`feminine_plural` | `bonne` → `bon`，`heureuse` → `heureux`，`froides` → `froid` |
| `verb_er`、`verb_ir`、`verb_re` | 直陈式现在时、未完成过去时、简单将来时、条件式、虚拟式、简单过去时和分词：`parlez`、`montrera` → `parler`；`remplissez` → `remplir`；`attend` → `attendre`（也包括 `mangeons`、`commençons`、`appelle`、`paie`、`achète`） |
| `irregular_verb` | 一张常见不规则动词表：être、avoir、aller、faire、pouvoir、vouloir、devoir、savoir、venir、tenir、prendre、mettre、dire、voir、écrire、lire、partir、sortir、ouvrir、offrir、recevoir、suivre……以及派生动词（`comprenons` → `comprendre`） |
| `irregular_adjective` | `nouvel` → `nouveau`，`tous` → `tout`，`vieille` → `vieux` |
| `elision` | `j'habite` 读成 `habite` → `habiter` |
| `hyphen` | `avez-vous` 读成 `avez` → `avoir`；`mois-ci` → `mois` |

- 不规则表认识的词形只用表里的答案（`peux` 是 `pouvoir`，不会当成 `peu` 的复数）；
  只有一种例外：去掉末尾 s 后仍是同一个动词的另一个词形时，也按复数读（`parties`：`partir` 和 `partie`；`vues`：`voir` 和 `vue`）。
- **不猜：**规则能找到、文件里也有的原形全部列出，每个写在““…”的变形”下面，并标出用到的规则。
  有好几个时（`suis`：`être` 和 `suivre`），页面会说明并全部列出（最多 6 个）。`match` 是 `"inflected"`。
- 前三步已经找到的词保持原来的答案。如果不规则表也认识它（`a` 忽略重音后找到 `à`，它也是 `avoir`），
  页面会加一句“也可能是另一个词的变形”，列出那个动词。
- 只有 `-er` 动词词干的重音变化（`achète` → `acheter`）才忽略重音，其他规则不忽略。
- 规则不管的：人名地名、带连字符的数字（`quarante-cinq`）、缩写，以及表里没有的动词。实测覆盖率：
  [F38B-wordforms-coverage.md](validation/F38B-wordforms-coverage.md)。

## 页面上

- 点（或轻点）法语文字里的一个词，或双击它：释义出现在文字下方的面板里。拖选几个词是在挑一个短语去收藏（阅读和听力页会出现保存条），所以不会自动查词；要查短语，请按“查选中的文字”。
  点按钮、链接、输入框，点题目、答案、证据引文，以及点文章或文字稿以外的文字，都没有反应。
- 键盘和手机：在输入框里输入词并按回车，或选中文字后按“查选中的文字”。
- 词的释义在一秒内出现（只是查内存）。
- 支持英文和简体中文界面。

## 请求

- `GET /dictionary/status` 返回 `{state: "disabled" | "ready" | "error", entries, message, format}`。
  `state` 为 `error` 时 `message` 说明原因，且不含文件路径。
- `GET /dictionary/lookup?word=…` 返回 `{word, normalized, found, match, entries: [{word, pos, meanings}], forms: [{lemma, of, rules, entries}]}`
  （没找到时 `entries` 和 `forms` 都是 `[]`，不是 null）。`match` 是 `exact`、`accent_folded`、`after_elision`、
  `inflected` 或空；`inflected` 时 `entries` 按顺序包含每个原形的词条。词为空或超过 100 个字符返回 400；没有可用词典返回 503（带 `state` 和 `message`）。

两个都是私人工作台路由（不在公开演示里），只读，不需要迁移，不保存任何状态。
