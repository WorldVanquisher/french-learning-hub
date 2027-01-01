# French Learning Hub

[English](README.md)

一个本地优先的 Go、SQLite 与 React 服务，用于把法语学习中的问题保存为可追溯的记录。每条记录之后可以被解释、
由人工更正、拆分为可复习的知识单元，并整理为长期稳定的 Concept；这些 Concept 可以被检索，并能追溯回原始问题。

## 要解决的问题

学习语言时提出的问题——在课堂上、日记里，或与 AI 助手的对话中——往往散落在一次次对话里。即使保存下来，
机器给出的解释也容易被误当成学习者自己的记录；后来的更正会悄悄覆盖先前的答案；而且没有人说得清哪条证据
支撑了哪个已学到的概念。

French Learning Hub 以学习者的原话为唯一事实来源，把关于它的一切——分析、人工更正、抽取的知识单元和
Concept 判断——作为独立的、版本化或只追加的记录保存。当前状态由这些历史推导得出，而不是覆盖历史。

## 工作流程

```text
学习者的问题（直接输入，或导入事先准备好的 capture 文档）
  -> Entry                    学习者的原始输入与上下文，永不改写
  -> Analysis（版本化）       默认本地规则分析器，可选 Anthropic 或 OpenAI
  -> Feedback（只追加）       接受 / 更正 / 拒绝；有效解释由此推导
  -> 知识抽取                 显式触发、依赖外部提供方；产生不可变的单元
  -> Concept Review          由人工把单元归入长期稳定的 Concept
  -> Knowledge Library       检索 Concept，并逐一追溯到来源
  -> 数据集与检索报告         只读的研究工具
```

整个系统贯穿两个区分：

- **证据与身份。** 抽取得到的单元是某次抽取的不可变证据；Concept 是长期的学习身份。重新抽取一条记录会产生
  新单元，而不会改写旧单元。
- **成员关系与支撑。** 一个单元可以*归入*某个 Concept（当前 SAME 成员关系）却不*支撑*它：支撑还要求该单元
  来自其记录的当前抽取版本，且未被学习者隐藏。支撑在读取时推导，从不存储。

完整说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（英文）。

## 当前功能

- 保存学习 **Entry**，并追加版本化的 **Analysis**：默认使用本地确定性规则分析器（无需 API key），也可选用
  Anthropic 或 OpenAI 分析器。
- 记录不可变的人工 **Feedback**，读取推导出的有效解释，以及支持 JSONL 导出的跨条目**学习清单**。
- 在工作台中把输入的学习问题保存为未分析的记录；或通过 API、工作台或 `cmd/capture` 命令行幂等导入事先准备好的
  `learning_capture_v1` 文档。两者都不调用模型。
- 写问题时可以点**这个我问过吗**：在你自己的服务器上按关键词查找以前的问题，显示当时的原话、现行解释（以及是否经过你纠正）
  和归入的 Concept。不调用模型，不保存任何内容；匹配的是词语而不是含义；公开演示不包含此功能。
- 显式运行**知识抽取**（Anthropic 或 OpenAI，默认关闭），配合固定的准入规则集和只追加的人工覆盖。
- 以**英文和简体中文**阅读生成的说明和单元陈述；两种语言由同一次显式提供方请求返回。独立的“说明语言”偏好决定显示哪种语言；
  旧记录仍可阅读，未记录语言时会明确标注。反馈会记录您审阅过的语言，并可分别更正每种语言。
- 为显式选择的一小批可审阅单元请求 **AI 辅助的概念建议**（可选，`SUGGESTION_PROVIDER`）。模型只会从有限的候选列表中提议
  已有概念并给出简短理由；建议作为参考证据存储，在您逐条确认之前不会改变任何内容。没有批量接受。
- 通过**阶段摘要**（分析 → 提取 → 概念决定）跟踪每条学习记录，并给出唯一的下一步；摘要由服务器的当前记录推导。
  可以在记录、已归入单元的 Concept、它们的来源记录和 AI 建议之间来回跳转，而不丢失当前位置。
- 在 **Concept Review** 工作台中审核单元：SAME、NEW CONCEPT、BROADER、NARROWER、RELATED、DISTINCT 与
  INVALID 判断，决定前可只读查看每个候选的当前支持证据及其背后的原始问题，保留只追加的历史和显式更正（也可在记录的单元查看页中更正）；DISTINCT 与关系类请求在响应丢失时可幂等恢复。
- 在只读的 **Knowledge Library** 中检索和浏览已整理的 Concept：以平实的语言显示状态，并能从每个单元链接到
  它所来自的记录及当时使用的确切解释。可选的**语义检索**模式按嵌入相似度排序 Concept，使用持久、可重建的
  Qdrant 索引和 SQLite 中的嵌入缓存，索引只能由显式的运维命令构建。索引任务通过租约串行执行，
  每次一步发布经过完整校验的集合；`semantic-index status` 会逐点校验当前索引。
  在 Concept 页面中还可以进行私人的**回忆练习**：只显示你选择的原始问题，点击后才显示已存储的解释，且不记录任何内容。在 Knowledge Library 的关键词结果中勾选两到五个 Concept，还可以在同一轮里轮流练习它们的问题。
- 用 YouTube 链接和你自己提供的法语文字稿进行考试式**听力**练习：一次显式、需主动开启的请求（`LISTENING_PROVIDER`）
  会生成几道经过文字稿核对的题目；答案和依据在你点击显示之前一直隐藏，没掌握的点可以保存为普通学习记录。
  可选的每日拉取会读取你的 YouTube 播放列表元数据（新视频等待你的文字稿），每天最多准备一个练习，并可通过 Telegram 通知；不会自动重试任何操作。
  合成练习册的 12 篇听力脚本可以连同题目导入为“仅脚本”课程，不调用模型；它们没有音频、视频或时间戳。
  显示答案之后，完整文字稿上有同样的、默认关闭的开关，可以标出你收藏的词（题目、答案、引用的依据句和听写从不标记）。
  有文字稿的课程可以用安装在你设备上的法语语音朗读（浏览器自带的语音合成；机器合成的朗读，不是录音；绝不使用浏览器报告为联网的语音），
  并提供逐句听写和差异提示（重音符号、同音词、不发音的词尾等）。听写有核对和换句的按键、可以只看有差异的句子；
  听写、写作编辑器和提问框下面有一排法语字符可点击输入。你输入的内容不打分；只有当你勾选把它附入并保存学习记录时才会发送。
  字幕文件（`.srt`、`.vtt`）或从 YouTube 文字稿面板复制的文字可以在浏览器里转换成带时间戳的文字稿行；不会从 YouTube 下载任何内容。
- 用编写好的示例文章或你自己的法语文章进行考试式**阅读**练习：文章始终可见，答案和高亮的依据只有在你点击显示后才出现；一次需主动开启的请求（`READING_PROVIDER`）可为你的文章准备题目；没掌握的点可以保存为普通学习记录（点“我没答对”之后，点一下“存进错题本”即可保存；已经保存过的不会多出一条记录）。你自己的文章也可以从 `.txt` 或 `.md` 文件载入，文件只在浏览器里读取。一个默认关闭的开关可以在文章中标出你收藏的词（你没有收藏的变位和复数形式可能漏标）。
- 在编写好的任务或你自己的任务上进行考试式**写作**练习：每份草稿都是一个不会被覆盖的版本；一次需主动开启的请求（`WRITING_PROVIDER`）为你选定的版本给出反馈，先给提示、后给建议，引文都对照该版本的原文核对；可以比较版本，也可以把一个错误保存为普通学习记录。
- 在编写好的题目上进行**口语**练习：在浏览器里录一段并回放（不发送任何内容，音频也永远不保存），也可以上传音频文件或直接输入你说的话。需主动开启的请求会转写你选定的那一段录音（`SPEAKING_TRANSCRIPTION_PROVIDER`：OpenAI，或 `local`，即你本机上的 Whisper 服务 `tools/speaking`），并针对你确认过的那一个文字稿版本给出反馈（`SPEAKING_PROVIDER`：Anthropic 或 OpenAI）；反馈只依据文字，从不评判发音。可以比较不同的录音，也可以把一个错误保存为普通学习记录。练习概览只把已确认文字稿有反馈的录音算作完成，为每个练习给出一个下一步建议并说明原因，还可以把全部练习记录（不含音频）导出为 NDJSON。
- 在**错题本**中集中复习四项技能里保存的错误：每一条都是普通学习记录，并链接到它所来自的确切题目、草稿版本或文字稿版本；可以按技能筛选、标记重练，并以回忆练习的方式重练（不打分）：显示参考之后，你输入的回答和参考不同的词会作为提示列出，结束时还可以只再练标为“还没掌握”的条目。改正后的句子、写作反馈里的建议写法和收藏的词，可以用安装在你设备上的法语语音听一遍。“语法”和“词汇”视图按支持单元的类型列出 Concept。在“词汇”中可以把已批准的词语连同例子一起保存，搜索收藏的词（重音可省略），打开每个例子的来源，并用回忆练习复习，也可以用收藏的例句做填空（一轮最多十句，自己打字，不打分），或者做听写：设备上装有法语语音时，每句只听、自己打出来，核对后才显示保存的句子和哪些词不同（一轮最多十句，不保存、不发送、不打分）；从列表中移除词语时，它的例子和记录都会保留。在阅读文章里（以及已揭示答案的听力文字稿里），还可以选中一个词或短语（开了词典时也可以直接点这个词），点“收藏”：它连同原句和出处单独保存（不是概念），显示在“词汇”页的“从文字收藏的词”里，可以移除，也可以做填空、听写或下载 Anki 文件。收藏的词，以及错题本里有参考句的改正句，可以下载为文本文件，用 Anki 的 文件 > 导入 打开；这只是在页面里生成的导出，不会从 Anki 读回任何东西，也没有在真正的 Anki 里试过。**主页**标签页列出七个学习板块和模拟考试，并可直接打开。
- 在**今日复习**中查看现在可以处理的事项：口语步骤和标记为重练的练习册错题，每项都说明原因和所依据的记录。从同一课多个修订版本保存的同一个问题只显示一次；每项都说明完成或没答对后下次什么时候复习（仅供参考，不会自动排程）。可以从错题笔记制作练习草稿，比较并恢复练习册脚本的修订，并在**本周**中按你自己的时区查看练习次数（活动少时只显示次数），最多可往前翻 52 周，也可以把最近 8 周的计数并排列出；还能看到写作和口语反馈里反复出现的错误类别（只有次数，每条都能回到出处）。可以把学习记录导出为 NDJSON（文字只在你选择时包括；从不导出音频或凭据），并把导出文件与已存储的内容比较（不会导入任何内容）。
- 进行限时的阅读理解**模拟考试**，题目只来自编写的阅读材料包。截止时间和答案都保存在服务器上，因此刷新或断网后可以继续；重复提交会返回同一个结果。提交后，每道题都会对照原文给出解析，答错的点可以保存，或用一道相关题目再练习。这只是练习，不是官方分数。
- 空库也能马上开始：在主页点一下即可加入**入门课程**，共十五天，由机器编写、没有经过人工审校（每天一篇阅读、一篇用设备法语语音朗读的听力脚本和一个写作任务；不调用模型）。之后移除它，只会删除你没做过的那几天；打了字但没保存的文字，以及只做过听写或只做过练习的那几天，不会保留。
- 在阅读或听力的文字、题目旁边可以**报告错误**：用一句话说明哪里不对，然后复制成纯文字，或保存在你的服务器上，在**我的报告**里查看并下载为 JSON。报告不会改动任何课程，也不会发送到别处。
- 查看有效标注，导出版本化的 Concept Annotation Dataset v1，检查其质量报告，并在同一评估样本上比较
  精确匹配、加权词法、BM25 以及可选嵌入检索基线。
- 将服务端与构建好的工作台打包成一个 Docker 镜像，带健康与就绪检查，并提供有文档的备份、恢复和升级流程。
- 工作台和公开演示可以使用**英文**（默认）或**简体中文**，通过语言选择器切换，并记住在浏览器中。只翻译界面文字：
  学习者内容、已存储及 AI 生成的文字、Concept 身份、ID、决定名称以及服务器的原始错误信息都按原样显示。
- 可以在私有工作台中试用可选的 **Endfield 预览**主题（主题 → Endfield 预览）。默认仍是标准外观；选择会记在浏览器中，且不会改变公开演示。
- 私有工作台左侧是分组的部分导航（手机上是一行横向条），跟随系统的浅色/深色设置；本地入口预览在 `/?portal`，打开工作区前会先检查服务器。构建时设置 `VITE_FLH_PUBLIC_DEMO_URL=https://…`，入口预览就会链接到公开演示。
- 工作台的每个部分都有自己的地址（`#/home`、`#/library`、`#/speaking` 等；知识库的搜索也会写入地址，如 `#/library?q=…`），可以收藏或刷新；浏览器的后退和前进会在各部分之间切换。打开的一节课或一个任务也算一步：后退回到它的列表，刷新后仍是这节课或这个任务。升级时仍开着的页面会提示服务器上已有更新版本，并提供刷新按钮。
- 可以在学习主页“从上次的地方继续”，它会打开你在每个部分最后做过的一项。知识库会标出匹配的词，并只在此浏览器中记住最近五次搜索。

## 它不是什么

这是一个单用户的学习数据服务和研究工具，不是聊天机器人、面向消费者的课程、间隔重复调度器或掌握度追踪器，
也不是自动的机器学习消解器。登录默认关闭；打开后（`FLH_AUTH_MODE=session`，见
[RELEASE.md “Signing in”](docs/RELEASE.md#signing-in-optional)（英文））也只是一位学习者的一个密码，不是账号体系：请在
localhost 或可信网络中运行。邀请别人使用时，每人一个独立实例（[docs/INVITE.md](docs/INVITE.md)，放在你自己配置的代理后面）；
这条路径还没有用真实 Docker 和公网入口跑过。知识抽取与语义检索需要你自行
配置外部提供方；没有基于规则的抽取器，也不会静默回退。Library 默认使用关键词前缀匹配；可选的语义模式需要嵌入服务和你构建的 Qdrant 索引，
其相似度分数不是概率，也不是身份判断。
参见[有意不实现的内容](docs/ARCHITECTURE.md#12-deliberately-not-built)。

## 环境要求

- Go 1.26.5（以 `go.mod` 为准）。SQLite 通过纯 Go 驱动 `modernc.org/sqlite` 内嵌，不需要 SQLite 服务器或
  CGO 工具链。
- `web/` 工作台需要 Node.js 22.23.5（`.nvmrc`；`web/package.json` 的 `engines` 为 `>=22.23.0 <23`）与 npm。CI 读取 `.nvmrc`。
- HTTP 示例需要 `curl`，`make verify` 与合成演示需要 Python 3。
- 仅在打包发布时需要带 Compose 插件的 Docker。

## 快速开始

```bash
cd web && npm ci && cd ..   # 首次安装锁定版本的前端依赖
make verify                 # 格式、文档事实核对、Go 测试与 vet、构建、前端检查
make run                    # API 位于 http://localhost:8080，数据库为 data/app.db
```

在另一个终端中：

```bash
curl -sS http://localhost:8080/healthz
curl -sS -X POST http://localhost:8080/entries \
  -H 'Content-Type: application/json' \
  -d '{"original_input":"Pourquoi dit-on je vais ?","original_context":"Étude du verbe aller."}'
curl -sS -X POST http://localhost:8080/entries/1/analysis
make capture ARGS="-file examples/captures/manual-example.json"
make capture ARGS="-batch -preview captures/*.json"   # 只做本地检查，不发送任何请求
make capture ARGS="-batch captures/*.json"            # 每个文件一个请求，逐个报告结果
```

批量模式一次最多发送 100 个文件，按路径顺序逐个原样提交；created、replayed、
conflict、invalid 仍由服务端判定。如果某个响应丢失，该文件会报告为
`unconfirmed`，命令以退出码 `3` 结束：用同样的文件重新运行即可，已经存储的
capture 会由服务端报告为 `replayed`，不会产生重复记录。详见
[docs/ARCHITECTURE.md §A.9](docs/ARCHITECTURE.md#a9-capture-cli)。

用 `cd web && npm run dev` 启动工作台，然后打开 `http://localhost:5173`。
[docs/QUICKSTART.md](docs/QUICKSTART.md)（英文）完整介绍首次运行，包括可选提供方，以及为什么全新数据库上的
研究报告为空。

## 带示例数据试用

```bash
python3 -B scripts/release/tryout.py            # 需要时加 --port N 或 --keep DIR
```

它会构建服务端，在 `127.0.0.1` 的空闲端口上用临时目录里的全新数据库启动（所有提供方关闭），在前面启动工作台
开发服务器，经 HTTP API 写入合成示例（“今日复习”条目、中法混合提问、两篇自编听力文字稿、一篇阅读短文和一个
写作任务），然后打印网址和可以试什么。按 Ctrl-C 会停掉两个进程并删除该目录；`--keep DIR`（须为仓库之外的
新目录或空目录）则保留。需要已装好 `web/node_modules`（`cd web && npm ci`；它不会替你安装），Go 模块和 `go.mod` 指定版本的
Go 工具链也须已在本机下载（构建时关闭 Go 代理）。服务端和工作台拿不到你的任何设置、密钥或 `.env`；这条命令不打开 `data/`，也不使用 Docker。只有当这条命令本身
被强行杀掉（`SIGKILL`、任务管理器）时，进程和目录才会残留。

## 两分钟合成演示

Knowledge Library 演示会构建服务端，用一个全新的隔离数据库在回环地址上启动，并通过公开 API 写入四条合成学习
记录和七个 Concept。它使用本地分析器和本地桩抽取器：不涉及 API key、付费提供方或个人数据库。

```bash
npm --prefix web ci && npm --prefix web run build
WORK=$(mktemp -d)/flh034-demo
sh scripts/demo/flh034/demo.sh setup "$WORK" "$PWD/web/dist"
# 打开 http://127.0.0.1:18934/，并按 docs/DEMO.md 操作
sh scripts/demo/flh034/demo.sh cleanup "$WORK"
```

<!-- doc-facts:allow defaults "127.0.0.1:18934": the fixed port of the synthetic demo launcher -->

演示步骤、数据内容、重启行为以及支持的平台（Linux 与 macOS）见 [docs/DEMO.md](docs/DEMO.md)（英文）。
准备步骤不计入两分钟的演示时间。

## 个人使用发布

`Dockerfile` 与 `compose.yaml` 把 API 和构建好的工作台打包为一个镜像，仅发布在 `http://127.0.0.1:8080`，
SQLite 数据位于 `./data/release`：

```bash
mkdir -p data/release
docker compose up -d --build   # 等待 docker compose ps 显示 "(healthy)"
docker compose stop
```

现有的 `data/app.db` 不会被自动迁移。只在服务停止时备份，通过暂存目录恢复，并在每次升级前备份：迁移只能向前
执行，旧镜像不得运行在新版本数据库上。对于已有学习数据的数据库，服务在记录一份校验通过的备份之前（`go run
./cmd/flh-migrate mark-backup`，或日常包装脚本自己的备份）或设置 `FLH_MIGRATE=apply` 之前，不会执行迁移；此时
`/readyz` 返回 503 `migration_backup_required`，数据库不做任何改动；此时该怎么做见
[DAILY_USE §6 Upgrade](docs/DAILY_USE.md#upgrade-nas)（英文）。完整流程见 [docs/RELEASE.md](docs/RELEASE.md)（英文）。

如需在私人日常使用中启用真实的分析器与抽取器，请通过 `scripts/daily/flh-daily.sh` 运行同一服务，并使用仓库之外的
一个私有设置文件（数据目录、提供方、模型、密钥）。脚本检查设置时不会打印密钥，并提供 `up`、`stop`、`backup` 与
`restore`。详见 [docs/DAILY_USE.md](docs/DAILY_USE.md)（英文）。

## 配置默认值

服务读取进程环境变量，以及其工作目录中可选的、未纳入版本控制的 `.env` 文件；进程环境变量优先。登录设置
（`FLH_AUTH_*`）和 `FLH_MIGRATE` 例外：它们只从进程环境变量读取，写在 `.env` 里不起作用（Compose 与
`flh-daily.sh` 会把它们作为环境变量传入）。默认配置不需要任何凭据：

| 变量 | 默认值 | 含义 |
| --- | --- | --- |
| `PORT` | `8080` | HTTP 端口 |
| `LISTEN_HOST` | 空（所有接口） | 可选的绑定 IP 字面量，例如 `127.0.0.1` |
| `DB_PATH` | `data/app.db` | SQLite 数据库文件 |
| `AI_PROVIDER` | `rule-based` | 分析器：`rule-based`、`anthropic` 或 `openai`（没有 `disabled`：rule-based 不调用任何服务） |
| `EXTRACTOR_PROVIDER` | `disabled` | 知识抽取器：`disabled`、`anthropic` 或 `openai` |
| `EXTRACTOR_CONTRACT` | `knowledge_extraction_v2` | 抽取契约；`knowledge_extraction_v3` 增加 depuis / pendant 规则（日常设置文件中推荐使用，见 [DAILY_USE §1](docs/DAILY_USE.md#1-one-time-setup-nas)） |
| `SUGGESTION_PROVIDER` | `disabled` | 概念建议：`disabled`、`anthropic` 或 `openai` |
| `SPEAKING_PROVIDER` | `disabled` | 口语反馈：`disabled`、`anthropic` 或 `openai`（转写由 `SPEAKING_TRANSCRIPTION_PROVIDER` 选择，没有 Anthropic 选项） |
| `EMBEDDING_PROVIDER` | `disabled` | 嵌入服务：`disabled` 或 `http` |
| `SEMANTIC_SEARCH` | `disabled` | 持久语义索引：`disabled` 或 `qdrant` |
| `HTTP_ALLOWED_HOSTS` | 仅回环名称 | 额外允许的精确 Host 名称或 IP |
| `HTTP_TRUSTED_ORIGINS` | 5173 端口的 Vite 开发源 | 允许发送写请求的浏览器源 |
| `FLH_AUTH_MODE` | `off` | `session`：任何 API 请求之前先要求输入一个密码（[Signing in](docs/RELEASE.md#signing-in-optional)）；只读进程环境变量 |
| `FLH_DICTIONARY_FILE` | 空 | 阅读和听力里“点词查义”用的本机词典文件；为空时什么都不读（[DICTIONARY.md](docs/DICTIONARY.md)） |
| `FLH_MIGRATE` | 空 | `apply`：在没有备份记录时也迁移含学习数据的数据库；只读进程环境变量，Compose 不转发 |

提供方设置（`ANTHROPIC_*`、`OPENAI_*`、`EMBEDDING_*`、`QDRANT_*`）与超时见 [`.env.example`](.env.example)，说明见
[ARCHITECTURE §10.2](docs/ARCHITECTURE.md#102-configuration)。未绑定到单个 workspace 的 Anthropic 组织
密钥还需要设置 `ANTHROPIC_WORKSPACE_ID`；否则请求会以 `provider_workspace_required` 失败。无效配置会阻止启动，
不会静默回退。不要提交凭据。

## 项目状态

上文描述的服务、工作台与打包均已在本仓库中实现。[docs/validation/](docs/validation/) 中带日期的验证报告记录了
检查内容、执行者与局限——例如 Docker 发布验收、工作台的浏览器验收、标注写请求的响应丢失调查，以及
Knowledge Library 在 Linux 上的验收和在 macOS 真实浏览器中的演练。报告会区分作者自验与独立评审；通过的报告
并不代表适用于所有环境。按主题整理、并链接到这些证据的开发历程见 [docs/history/](docs/history/README.md)（英文）。

## 文档

| 文档 | 用途 |
| --- | --- |
| [docs/QUICKSTART.md](docs/QUICKSTART.md) | 从全新检出开始的首次运行 |
| [docs/DEMO.md](docs/DEMO.md) | 合成数据的 Knowledge Library 演示 |
| [docs/SEMANTIC_SEARCH.md](docs/SEMANTIC_SEARCH.md) | 可选语义检索：配置、索引操作、故障恢复、Go 代码导读 |
| [docs/RELEASE.md](docs/RELEASE.md) | Docker 发布、备份、恢复、升级、浏览器边界设置 |
| [docs/DAILY_USE.md](docs/DAILY_USE.md) | 使用真实提供方的私人日常使用：设置文件、启动/停止、隧道、哪些步骤调用模型、日常流程、备份/恢复、升级与健康检查 |
| [docs/DAILY_USE.md §17](docs/DAILY_USE.md#17-export-notes-into-an-obsidian-vault) | `cmd/obsidian-export`：把部分记录写成 `<vault>/FLH/` 下的 Markdown 笔记；默认不单独导出你的原文，但改正句和解释可能引用它（不是匿名化） |
| [docs/INVITE.md](docs/INVITE.md) | 邀请制使用：每个受邀人一个独立实例（`scripts/invite/`）；哪些步骤要 root、外部账号或花钱；每实例固定网络、定时备份和清理、恢复、导出和删除。尚未用真实 Docker 和公网入口跑过 |
| [docs/releases/v1.6.0.md](docs/releases/v1.6.0.md) | v1.6.0 发布说明：首页从第一天没做过的入门课接着做，Continue 打开你最后做过的内容，听力也能一键存进错题本，加了十五天的浏览器走查；没有迁移 |
| [docs/releases/v1.7.0.md](docs/releases/v1.7.0.md) | v1.7.0 发布说明：手机上用一天不丢打的字（刷新、断网、重启、升级后都留在这台设备上），一次只出一个提示，收藏按钮在查词面板里，存下的词显示日期和意思，Review Today 跨天跨时区重读，Docker Compose 也能用本地词典 |
| [docs/releases/v1.5.0.md](docs/releases/v1.5.0.md) | v1.5.0 发布说明：15 天入门课程、选中文字即可收藏生词、从本机词典文件点词查义（默认关）、内容报错、“I missed it”后一键存入错题本、迁移 025 和 026 |
| [docs/releases/v1.4.1.md](docs/releases/v1.4.1.md) | v1.4.1 发布说明（包含 v1.4.0）：本周可看更早的几周、更会认出问过的问题、法语字符栏、听写快捷键、从文件载入文字稿或文章、记录总数和 JSONL 下载、阅读中标出收藏的词、例句填空、跨 Concept 回忆练习和反复出现的错误 |
| [docs/releases/v1.4.0.md](docs/releases/v1.4.0.md) | v1.4.0 发布说明（随 v1.4.1 一起发布）：口语转写支持 CUDA GPU、邀请制实例脚本、请求体上限、本机朗读和听写、未接线的账户试验 |
| [docs/releases/v1.3.0.md](docs/releases/v1.3.0.md) | v1.3.0 发布说明：默认打开主页、修复浏览器登录、更严格的历史导出检查、数据库版本较新时告警、滚动区域可用键盘访问 |
| [docs/releases/v1.2.0.md](docs/releases/v1.2.0.md) | v1.2.0 发布说明：维护版本（焦点修复、demo 打包检查、大小写文件名、代理契约） |
| [docs/releases/v1.1.0.md](docs/releases/v1.1.0.md) | v1.1.0 发布说明：备考练习、Anthropic 服务商、可选登录、有保护的升级 |
| [docs/releases/v1.0.0.md](docs/releases/v1.0.0.md) | v1.0.0 发布说明，以及[全新安装与健康检查](docs/releases/v1.0.0-install.md)命令 |
| [docs/AWS_DEMO.md](docs/AWS_DEMO.md) | 只读公开演示的 AWS 运维手册：单台 EC2，通过 Session Manager 私下预览；可选的公开 HTTPS 入口已准备、尚未启用（FLH-088） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 系统如何工作；附录 A 为 HTTP API 参考 |
| [web/README.md](web/README.md) | 工作台各视图与标注行为 |
| [docs/LISTENING_WORKBOOK.zh-CN.md](docs/LISTENING_WORKBOOK.zh-CN.md) | 用练习册的 12 篇听力脚本学习（书面脚本，没有录音）：本机语音朗读和听写、一节课的完整流程、答案对照、练习册更正后更新课程、错题本和可打印的十分钟学习包（简体中文） |
| [docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md](docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md) | 可重复的本地学习流程（简体中文），配合[捕获提示词](docs/CAPTURE_PROMPT.zh-CN.md) |
| [docs/history/](docs/history/README.md) | 设计如何演进，附日期与证据 |
| [docs/blog/](docs/blog/README.md) | 回顾性文章草稿 |
| [docs/plans/](docs/plans/)、[docs/validation/](docs/validation/) | 原始任务约定与验证报告 |
| [AGENTS.md](AGENTS.md) | 面向在本仓库工作的编码代理的说明 |
| [docs/contracts/](docs/contracts/README.md) | 按功能划分的编码代理契约，由 AGENTS.md 索引 |

除 `docs/LOCAL_LEARNING_WORKFLOW.zh-CN.md`、`docs/CAPTURE_PROMPT.zh-CN.md` 与 `docs/LISTENING_WORKBOOK.zh-CN.md` 外，上述文档均为英文。

## 仓库结构

```text
cmd/server, cmd/capture    服务端入口；轻量 capture 命令行
cmd/semantic-index         可选语义索引的运维命令行
cmd/history-export         把学习记录导出写入你选择的目录
cmd/obsidian-export        把错题、收藏词、本周练习和解释写进 Obsidian vault
cmd/flh-migrate            迁移闸门的状态查看（只读）与备份记录
cmd/listening-pull         执行一次每日听力拉取（镜像中也有）
internal/                  domain、application、storage/sqlite、transport/http、config；
                           提供方：analyzer、extractor、suggester、llm、
                           embedding、vectorindex；练习：listening、reading、
                           writing、speaking、exam；captureclient、clientauth、
                           historyexport、obsidianexport、learningunits、publicdemo、
                           starter（入门课程内容包）、dictionary；internal/tenancy
                           是未接入的「每账户一个数据库」试验
migrations/                内嵌、只向前的 SQL 迁移
tools/extraction/          知识点提取模型的数据准备与评测工具
                           （合成、未审核；没有训练好的模型；见其 README）
cmd/extraction-render      用生产代码渲染与校验提取提示词
web/                       React + Vite + TypeScript 工作台
examples/captures/         learning_capture_v1 示例文档
captures/, seed_demo.py    16 个合成 capture 及其导入脚本，脚本会写入你指定的
                           运行中后端
scripts/demo/flh034/       合成数据的 Knowledge Library 演示
scripts/validation/        各验证报告使用的隔离验证脚本
deploy/aws/                在 EC2 上运行只读演示的 Terraform 与主机工具
                           （见 docs/AWS_DEMO.md）
content/workbooks/         合成、未审核的法语练习册（阅读/听力、写作/口语），
                           以规范 JSON 保存，并附适配文件
tools/workbooks/           练习册构建、质量检查、排版渲染与答案泄露扫描
docs/                      上面列出的文档
```

## 开发

```bash
make test           # go test ./...
make vet            # go vet ./...
make fmt            # gofmt -w .
make build          # bin/server
make build-capture  # bin/capture
make build-semantic-index  # bin/semantic-index
make build-listening-pull  # bin/listening-pull
make verify         # 不修改文件的发布检查；需要 web/node_modules（npm ci）
```

修改某个功能之前，先读 [docs/contracts/](docs/contracts/README.md) 中它的契约（英文）；
[AGENTS.md](AGENTS.md) 中的表格说明哪个契约管哪些文件。

## 许可证

本项目以 [MIT 许可证](LICENSE)发布。Copyright (c) 2026 Sirui Liu。该许可证适用于本仓库自身的代码与文档；
第三方依赖保留各自的许可证。
