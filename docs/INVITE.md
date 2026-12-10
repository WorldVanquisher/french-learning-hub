# 邀请制实例：owner 上机手册

目标：从零到第一个受邀人能登录；之后怎么备份、升级、导出和删除。每个受邀人一个独立实例（现有 FLH
版本、自己的数据库、密码、端口、域名），AI 默认关闭。

**哪些验过**：实例脚本有单测（假 docker）；登录、隔离、备份/恢复/删除、固定子网、备份清理、从误删/损坏
恢复（逐字节和逻辑哈希对照）在本机用本地编译的进程演练过（[记录一](validation/INVITE-DRILL-20261201.md)、
[记录二](validation/INVITE2-DRILL-20261202.md)）。**没有验过**：真实 docker（构建、启动、网络，包括固定
子网和代理看到的网关地址）、nginx、Cloudflare Tunnel、TLS、systemd 定时器的安装和触发（只生成了单元文件、
校验了日历写法）、logrotate。下面标“未实测”的步骤第一次做时请逐条看输出。

命令都在仓库根目录运行，除非写明。`inv` 指 `python3 -B scripts/invite/flh_invite.py`（可以
`alias inv='python3 -B scripts/invite/flh_invite.py'`）。

## 0. 总览

| 步 | 做什么 | 要 root | 要登录外部服务 | 要花钱 |
|---|---|---|---|---|
| 1 | 决定、改隐私文字 | 否 | 否 | 否（找人看条款则可能） |
| 2 | 准备机器和代码副本 | 视情况（装包） | 否 | 否 |
| 3 | 建实例、启动 | 否（能用 docker 的账户） | 拉基础镜像和依赖要联网 | 否 |
| 4 | 本机检查、核对网络和代理地址 | 否 | 否 | 否 |
| 5 | nginx 和日志轮转 | **是** | 否 | 否 |
| 6 | Cloudflare Tunnel 和 DNS | **是**（服务和配置） | **Cloudflare、域名注册商** | 域名已有；Tunnel 用免费档（价格以官网为准） |
| 7 | 从外网验收 | 否 | 否 | 否 |
| 8 | 发邀请、发密码 | 否 | 你的聊天工具 | 否 |
| 9 | 装备份和清理定时器、异地备份 | 否（用户级 systemd） | 异地存放处 | 异地存储可能收费 |

持续成本：家里机器的电费；域名续费；AI 关着所以没有调用费用。

**绝对不要碰日常实例。** 不要在仓库目录里裸跑 `docker compose down/up`（那就是日常项目
`french-learning-hub`）。实例脚本会拒绝日常数据目录、`~/.config/flh` 和日常项目名；手敲的
docker 命令没有任何保护。

## 1. 先定

- 分发方式、邀请谁、几个人、他们在哪些国家（影响要不要找人看条款）。
- 填 [`invite/`](invite/) 里六个草稿的方括号：[隐私说明](invite/privacy.zh-CN.md)
  （[English](invite/privacy.en.md)）、[使用须知](invite/terms.zh-CN.md)（[English](invite/terms.en.md)）、
  [邀请信](invite/invitation.zh-CN.md)（[English](invite/invitation.en.md)）。里面的天数是**你的承诺**，
  定了就要在第 9 节照做。
- AI：默认全关。关着时受邀人没有知识抽取，知识库和词汇表基本是空的。要给某人开见第 11 节。

## 2. 准备机器

- 已有：docker（含 Compose v2）、python3、sqlite3、sha256sum。
- 建议给邀请实例单独放一份固定版本的代码副本，和你日常用的分开，升级互不牵连。
- 实例根目录默认 `~/flh-invite`（脚本创建，0700）。换位置用 `--root` 或 `FLH_INVITE_ROOT`。
  放在加密磁盘上更好；放哪里要和隐私说明一致。
- 单独的系统账户能多一层隔离，但能用 docker 的账户基本等于 root，收益有限；第一阶段用你的账户即可。

## 3. 建实例并启动（未实测真实 docker）

```sh
inv new alice                       # 默认域名 flh-alice.vanquisher.world；可用 --host
inv check alice                     # 只解析配置（会调用 docker compose config），不启动
inv up alice                        # 构建镜像 flh-invite-alice:local 并启动
inv list
```

`new` 生成 `~/flh-invite/alice/`：`settings.env`（登录开启、cookie 只走 HTTPS、AI 全关、没有 key）、
`auth/password`（随机密码，只在这个文件里，不打印）、`override.yaml`、`data/`。端口从 18201–18299
分配，用过的不再给别人。

`check` 应显示项目 `flh-invite-alice`、`analysis: rule-based`、`sign-in: session`、数据库路径在
`~/flh-invite/alice/data`。**任何一项指向日常实例就停下。**

脚本在 `up`、`upgrade`、`restore` 前拒绝：登录被关、域名被改、配置了 AI 或外部服务（除非
`--allow-ai`）、语音转写指向本机服务、服务地址不是公网 `https://`（后两条一律拒绝，见第 11 节）。
每个调用 docker 的命令前拒绝：软链接、数据目录或端口被改、override 被改。

## 4. 本机检查、网络和代理地址

```sh
python3 -B scripts/invite/probe.py http://127.0.0.1:<端口> --host flh-alice.vanquisher.world
```

最后一行应是 `probe: OK`。它先确认匿名读是 401，否则立刻停止、不发任何写请求。

**每个实例的网络是固定的。** `new` 按实例编号给它算一个 /28，写进 `instance.json` 和生成的
`override.yaml`（`networks.default.ipam`），Compose 建网络时就用它：

| 项 | 值 |
|---|---|
| 地址池 | `10.250.0.0/16`（`new --subnet-pool` 可换成 10.0.0.0/8 里的 /16 到 /26） |
| 第 N 个实例（N 从 1 起，用过不再给别人） | 子网 `10.250.0.0 + 16×N` 的 /28 |
| 网关 | 子网的第一个地址 |
| 例 | alice：`10.250.0.16/28`，网关 `10.250.0.17`；bruno：`10.250.0.32/28`，网关 `10.250.0.33` |

池避开了 Docker 默认地址池（172.17–31 段、192.168.0.0/16）和常见家用网段（192.168.x.x、10.0.0.x、
10.0.1.x、10.1.1.x、10.10.x.x）、Tailscale（100.64/10）以及 Kubernetes 常用的 10.96/12、10.233/16。`new`
还会跳过和已有实例（含 `removed/` 里的）重叠、或和本机现有路由（`/proc/net/route`）重叠的块，池用完时拒绝。

**`FLH_AUTH_TRUSTED_PROXIES` 就是这个网关的 /32**（例 `10.250.0.17/32`），`new` 自动填，不需要再
“按实测收紧”。依据：nginx 和 cloudflared 在宿主机上连回环端口，容器看到的来源是该实例网络的网关
（**推断，未实测真实 docker**）。`up`、`upgrade`、`restore` 之前脚本会核对这一行没被改动；只有 `new
--trusted-proxies` 明确指定的实例才允许不同。

首次 `up` 之后**核对一次**（第一次用真实 docker 时必做）：

```sh
docker network inspect flh-invite-alice_default --format '{{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{end}}'
# 应等于 instance.json 里的 subnet 和 gateway
docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' | grep 10.250.
# 只应出现各实例自己的网络。别的网络占用了这个池时 docker 会在 up 时报 "Pool overlaps"：
# 改用 new --subnet-pool 换池（已有实例要 remove 后重建）
```

如果网关不是写下的值，所有访客会被算作同一个来源：任何人连错 5 次密码就让受邀人一分钟登不进去
（本地进程演练里复现过）。第 7 步的“换网络仍能登录”会再验一次。

**在固定子网之前建的实例**（`instance.json` 没有 `subnet`）会被拒绝并提示重建；真实 docker 没有跑过它们
（推断），所以没有迁移命令。

## 5. nginx 和日志轮转（root，未实测）

```sh
nginx -V 2>&1 | grep -o http_realip_module        # 要有输出；没有 nginx 先装 nginx 和 logrotate
python3 -B scripts/invite/proxy/render.py --out /tmp/flh-invite-proxy-$(date +%s)
```

生成 `flh-invite.conf`（只听 `127.0.0.1:18080`，按域名分到各实例端口）和 `cloudflared.yml`。

- 如果这台机器已经按 demo 的手册装好 nginx：只需把 `flh-invite.conf` 放进 `/etc/nginx/conf.d/`。
- 否则先确认发行版默认的 `nginx.conf` 没有对公网监听 80，并且 `http { }` 里有
  `include /etc/nginx/conf.d/*.conf;`、`server_tokens off;`、`access_log off;`。

```sh
sudo install -d -m 0750 -o http -g http /var/log/flh-invite     # 用户名按发行版的 nginx 用户改
sudo install -m 0644 <生成目录>/flh-invite.conf /etc/nginx/conf.d/
sudo install -m 0644 scripts/invite/proxy/flh-invite.logrotate /etc/logrotate.d/flh-invite
sudo nginx -t && sudo systemctl reload nginx
ss -ltn 'sport = :18080'                                        # 只有 127.0.0.1
```

日志文件不存在时 nginx 会创建它；确认 `logrotate.timer` 已启用。隐私说明写了“代理日志 14 天、不记
地址和查询串、错误日志关闭”，这一步没做那几句就不成立。

## 6. Cloudflare Tunnel 和域名（外部登录 + root，未实测）

和 demo 入口的共存方式（**推荐子域名，不用路径**）：

| 方式 | 结论 |
|---|---|
| demo 在 `flh.vanquisher.world`，每个实例 `flh-<名字>.vanquisher.world` | **推荐**。每个实例是独立来源，cookie 和浏览器本地存储互不可见；demo “无账户无 cookie”的文字不用改 |
| 同一域名下用路径（`flh.vanquisher.world/alice/`） | 不可行：工作台固定请求 `/api`、`/assets`，服务器没有路径前缀设置；同源还会共享浏览器存储 |
| 两级子域（`alice.flh.vanquisher.world`） | 免费通配证书一般只覆盖一级（推断，需核对） |

子域名里的 `<名字>` 会出现在 DNS 里，用代号，不要用受邀人的真名。

1. 域名接入 Cloudflare（整个域的 NS 迁过去；**现有邮件转发要重建**）。按 demo 上线手册的 DNS
   迁移清单做，两边只做一次。
2. **一台机器一个 cloudflared 服务、一份配置。** 已经为 demo 建过隧道：把生成的 `cloudflared.yml`
   里各实例的 `hostname`/`service` 规则抄进 `/etc/cloudflared/config.yml`，放在最后一条
   `http_status:404` **之前**，不要覆盖整个文件。没建过：`cloudflared tunnel login`、
   `cloudflared tunnel create <隧道名>`，把凭据文件放进 `/etc/cloudflared/`（0600），填模板里两处占位。
3. 每个实例：

```sh
sudo cloudflared --config /etc/cloudflared/config.yml tunnel ingress validate
cloudflared tunnel route dns <隧道名> flh-alice.vanquisher.world
sudo systemctl restart cloudflared          # demo 也会短暂中断
```

4. Cloudflare 面板：关掉会改页面或种 cookie 的功能；给这些域名设“绕过缓存”。免费档的脚本拦截
   功能可能挡住第 7 步的探测。

## 7. 从外网验收（手机热点，不在家里网络上）

```sh
python3 -B scripts/invite/probe.py https://flh-alice.vanquisher.world
```

要 `probe: OK`（需要把仓库里的 `scripts/invite/probe.py` 和 `docs/validation/R6-ROUTES.json` 按原相对
位置拷到外网那台电脑上）。公网上它不检查“错误 Host”。然后手工：

- [ ] 浏览器打开 `https://flh-alice.vanquisher.world/api/auth/login`（页面里不提供入口按钮，要直接打开这个地址），用 alice 的
      密码登录，跳回首页后记一条问题，刷新后还在。提交表单后出现 “cross-origin browser request is not
      allowed” 时，检查 nginx 的 `Referrer-Policy` 是否仍是 `same-origin`（`no-referrer` 会让浏览器把
      Origin 发成 `null`）。
- [ ] alice 的密码登录不进另一个实例。
- [ ] **来源地址链路**：用手机热点连输 5 次错误密码，第 6 次提示过多；**换另一个网络**用正确密码
      仍能登录。换网络也被限制，说明第 4 步的代理地址或 realip 没配对。
- [ ] `/var/log/flh-invite/access.log` 里没有 IP，没有 `?q=`。
- [ ] 日常实例和 demo 照常。

## 8. 邀请

1. 发[邀请信](invite/invitation.zh-CN.md)，附隐私说明和使用须知。
2. 等对方明确回复同意，记下日期。
3. 单独发密码：`cat ~/flh-invite/alice/auth/password`（只在你的终端显示），用私聊发送。

## 9. 日常运维

### 备份和清理（可以自动）

手动：

```sh
inv backup alice        # 一个实例
inv backup --all        # 每个有数据库的实例，停几秒；没有数据库（从没启动过）的跳过；一个失败不影响其余，最后退出码 1
inv prune               # 只列出会删什么（默认不删）
inv prune --apply       # 真的删
```

`prune` 删：① 每个实例 `data.backups/` 里超过 `--keep-days`（默认 14）的备份和 `.incomplete`，但**始终留
最新一份**；② 超过同样天数的 `data.before-restore-*`、`data.restore-*`（恢复留下的旧数据，也含内容）；
③ `removed/` 里**移走超过 `--removed-days`（默认 2）天**的实例（含它的备份）。天数按目录名里的时间
戳算。不碰 `data/`、不跟软链接；任何一个实例出错只影响它自己，最后退出码 1。若某个有数据库的实例
最新备份超过 `--max-backup-age-days`（默认 10）或根本没有，也退出码 1，所以备份悄悄停了会让定时任务
显示失败。**它不调用 docker**；删实例后的 docker、代理、DNS 和异地副本仍要按下面“删除请求”手工做，
`prune` 删实例时会把这些步骤打印出来。

定时（用户级 systemd，不要 root；脚本只生成文件，装不装由你）：

```sh
python3 -B scripts/invite/systemd/render.py --out ~/flh-invite-units         # 默认每周备份、每天清理
#   可调：--backup-calendar 'Sun *-*-* 03:30:00' --prune-calendar daily --keep-days 14 --removed-days 2
mkdir -p ~/.config/systemd/user
install -m 0644 ~/flh-invite-units/flh-invite-*.service ~/flh-invite-units/flh-invite-*.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now flh-invite-backup.timer flh-invite-prune.timer
systemctl --user list-timers 'flh-invite-*'
loginctl enable-linger "$USER"        # 没登录也要跑就需要；被拒绝时要 root
systemctl --user start flh-invite-backup.service && journalctl --user -u flh-invite-backup -e   # 立刻试一次
```

停用：

```sh
systemctl --user disable --now flh-invite-backup.timer flh-invite-prune.timer
rm ~/.config/systemd/user/flh-invite-{backup,prune}.{service,timer}
systemctl --user daemon-reload
```

默认值来自决策单 W24：每周一次备份、本机保留 14 天、提出删除后 3 天内删实例（脚本默认实例被移走满
2 天后删；**你要在收到请求当天或次日执行 `inv remove`**，否则承诺的 3 天不成立）。每周一次加 14 天保留
意味着任何时候本机有 2 到 3 份。改这些数字要同时改[隐私说明](invite/privacy.zh-CN.md)里的方括号。

**自动化没有做的**：异地副本（备份只在本机；要异地就自己加密后拷走，并记进副本清单，否则“删除请求”
没法兑现）、磁盘快照、备份成功的通知（只能看 `systemctl --user --failed` 和 `journalctl`）。

### 恢复

```sh
inv restore alice ~/flh-invite/alice/data.backups/flh-<时间>
sqlite3 -readonly ~/flh-invite/alice/data/app.db .dump | sha256sum                    # 恢复后的内容哈希
sqlite3 -readonly ~/flh-invite/alice/data.backups/flh-<时间>/app.db .dump | sha256sum  # 应相同
```

只接受这个实例自己目录里的备份（防止把别人的数据恢复给他）。异地副本要先拷回该目录，**拷之前核对
是谁的**。恢复前脚本核对备份的校验和；备份被改过会拒绝，不停服务、不动现有数据。原数据保留在
`data.before-restore-<时间>`，14 天后 `prune` 会删，也可以确认无误后自己删。恢复后受邀人要重新登录，
备份之后写的记录会丢。

本地进程演练过三种情况（[记录二](validation/INVITE2-DRILL-20261202.md)）：数据目录被清空、数据库文件被写坏
（`integrity_check` 失败）、备份被改一个字节（拒绝）；前两种恢复后 `app.db` 与备份逐字节相同、内容哈希相同、
备份后写的那条记录消失。容器里的恢复（`up -d --force-recreate`）没有真实 docker 验过。

### 升级

在实例用的代码副本里切到新版本，然后：

```sh
inv upgrade all         # 逐个：先备份，再构建启动；第一个失败就停，列出没做的
```

回滚见 [RELEASE.md](RELEASE.md) “Upgrades and migration rollback limits”：旧版本不能跑在被新版本
迁移过的数据上。升级前先对一个实例做，确认正常再 `all`。

### 重置密码

```sh
python3 -c 'import secrets; print(secrets.token_urlsafe(24))' > ~/flh-invite/alice/auth/password
inv stop alice && inv up alice          # 旧密码和旧会话失效
```

覆盖写入保留原文件的 0600 权限；用 `stat -c %a` 确认。

### 暂停某人

`inv stop alice`（数据不动）；恢复用 `inv up alice`。注意 `inv up all` 会把暂停的也启动。

### 导出请求（对方要全部数据）

页面里的历史导出不是全量。全量按下面做（`sh`，临时目录用完即删）：

```sh
inv backup alice
latest=$(ls -d ~/flh-invite/alice/data.backups/flh-*Z | tail -n 1)
tmp=$(mktemp -d ~/flh-invite-export.XXXXXX)
cp "$latest"/app.db* "$tmp"/                       # 不要直接打开备份本身，会改动它
sqlite3 "$tmp/app.db" "VACUUM INTO '$tmp/export.db';"
sqlite3 -readonly "$tmp/export.db" 'PRAGMA integrity_check;'   # ok
# 加密后把 export.db 发给本人（这是 SQLite 文件），然后：
rm -r -- "$tmp"
```

### 删除请求（承诺：服务器上 3 天内，其他副本 30 天内；以你填的天数为准）

1. 问对方要不要先导出。核实请求确实来自本人。记下收到日期。
2. 停掉并归档，再彻底删除。`remove` 要二次确认；之后要么等清理定时器在 2 天后删（`prune --apply`），
   要么马上自己删（`purge` 也要二次确认）：

```sh
inv remove alice        # 停服务，移到 removed/，列出备份位置（收到请求当天或次日做）
inv purge alice         # 立刻删除数据库、备份、恢复残留、密码；不做就由 prune 在满 2 天后删
```

`remove` 之后反悔：`inv recover alice`（只在被 prune/purge 删掉之前有效）。

3. 逐项勾（**脚本删不到这些**）：

- [ ] 在仓库目录**之外**运行 `docker compose -p flh-invite-alice down`（删容器和它的日志、网络）
- [ ] `docker image rm flh-invite-alice:local`
- [ ] 从 nginx 配置（重新生成 `flh-invite.conf`）和 cloudflared 规则里去掉域名并重载；删 DNS 记录
- [ ] 异地备份副本，按你的副本清单逐个删；云存储的版本历史和回收站也清空
- [ ] 本机磁盘快照、NAS 快照、整机备份里包含 `~/flh-invite` 的部分（记下它们最迟哪天过期）
- [ ] 做过的导出文件、临时目录、发给自己的附件、排障时拷出来的副本
- [ ] 密码管理器里的条目
- [ ] 代理日志（不含地址和内容，14 天自然过期）
- [ ] 查一遍：`ls -a ~/flh-invite ~/flh-invite/removed`，没有这个名字
- [ ] 告诉对方完成日期；记一条“实例 alice 于某日删除”

**从整机备份或快照恢复过 `~/flh-invite` 之后**，按删除记录把删过的实例再删一次，否则人会“复活”
（演练里用一份异地副本把删掉的记录恢复了出来）。第三方（Cloudflare 等）已记录的内容删不掉。

## 10. 出问题时

- 日志：`inv logs alice`。不要直接手敲 `flh-daily.sh`：隔离模式的环境变量漏一个就会指向日常实例。
- 入口全关：`sudo systemctl stop cloudflared`（demo 一起下线）。只关一个人：`inv stop <名字>`。
- 怀疑密码泄露：重置密码。怀疑数据被别人看到：停实例，按隐私说明的时限告知本人。

## 11. 给某人开 AI（默认不做）

应用里**没有任何次数或金额上限**。要开就给这个人单独的 provider key（单独的 workspace），在
provider 控制台设月度花费上限（**先核对控制台支持**），告诉对方会发什么给谁并取得同意、改隐私说明，
然后手工编辑他的 `settings.env`（键名见 `scripts/daily/daily.env.example`，超时要求同
[DAILY_USE.md](DAILY_USE.md)），`inv check alice`、`inv up alice --allow-ai`。不要把你自己日常用的
key 抄进去，也不要两个实例共用一个 key。

**语音转写不能指向你自己的本机服务。** 新实例的 `SPEAKING_TRANSCRIPTION_PROVIDER` 是 `disabled`，
受邀实例只接受 `disabled` 或 `openai`；写成 `local`（`tools/speaking` 的 Whisper，例如你笔记本上的
GPU 服务）时，`up`、`upgrade`、`restore` 一律拒绝，`--allow-ai` 也不放行。从自己的 `daily.env`
抄设置时不要带上那几行。

**服务地址只能是公网 `https://`。** `up`、`upgrade`、`restore` 检查下面这些行，只要有值就查（对应的功能没开
也查），不合格就拒绝，`--allow-ai` 也不放行，没有别的绕过参数：

`OPENAI_BASE_URL`、`ANTHROPIC_BASE_URL`、`EMBEDDING_BASE_URL`、`SPEAKING_TRANSCRIPTION_BASE_URL`、
`YOUTUBE_API_BASE_URL`、`TELEGRAM_API_BASE_URL`、`QDRANT_URL`

| 写法 | 结果 |
|---|---|
| 没有这一行，或值为空 | 放行。有默认值的用默认地址（官方 API；`QDRANT_URL` 默认是 `http://qdrant:6333`，但实例脚本不启动 `qdrant` 服务，受邀实例里这个默认地址用不了）；`EMBEDDING_BASE_URL`、`SPEAKING_TRANSCRIPTION_BASE_URL` 没有默认值 |
| 公网主机名或公网 IP 的 `https://` 地址（可带端口和路径） | 放行 |
| `http://` 或没写协议；带用户名、`?`、`#`、`\`、`$`、空格或非 ASCII 字符 | 拒绝 |
| 回环、私网、链路本地、CGNAT 和 Tailscale（100.64/10、fc00::/7）、未指定、组播和保留地址；IPv4 映射、NAT64、6to4 的 IPv6 写法 | 拒绝 |
| 十进制、十六进制、八进制或缩写的 IP（如 `2130706433`、`127.1`） | 拒绝 |
| `localhost`、`*.localhost`、`*.local`、`*.internal`、`*.ts.net`、不带点的主机名 | 拒绝 |
| 其他主机名：在本机解析，任何一个结果不是公网地址 | 拒绝 |
| 主机名解析失败或没有结果 | 拒绝（查不出指向哪里就不启动；断网时恢复带自定义地址的实例也会被拒绝） |

拒绝时会说出是哪一行和原因（不打印值）。改法：删掉那一行（`OPENAI_BASE_URL` 删掉就用官方地址），或换成公网
`https://` 地址。

**这个检查挡不住的**（仍要靠你自己）：

- 解析是在宿主机上做的，容器里的解析结果可能不同（`/etc/hosts`、分流 DNS、容器的 DNS 设置）；检查之后
  DNS 也可以改指内网。
- 你自己的公网 IP，或指向它、再转发回家里机器的公网域名。
- 公网服务返回跳转把请求引到别处：只有 YouTube 和 Telegram 客户端不跟随跳转。
- 只在 `up`、`upgrade`、`restore` 时查，拒绝时也不会停掉正在跑的容器；怀疑它在用不合格的地址，先 `inv stop <名字>`。改了 `settings.env` 而没有重建容器时，已有容器仍用旧值；这个检查
  上线之前建的容器，要到下一次 `up`、`upgrade` 或 `restore` 才会被查到（`backup` 停了再启动的是原来的容器，推断）。
- 手工运行 `flh-daily.sh` 或 docker 命令不经过这个检查；写在 `settings.env` 之外的代理配置（例如 Docker
  客户端的代理设置）也不在检查范围内（推断，未实测真实 docker）。

## 12. 这一阶段不提供

账户和邀请码、自助改密码、单条记录删除、异地备份、备份成功的通知、用量限额、监控告警。超过大约 10 人再考虑单进程
多账户的版本。
