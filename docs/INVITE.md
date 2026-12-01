# 邀请制实例：owner 上机手册

目标：从零到第一个受邀人能登录；之后怎么备份、升级、导出和删除。每个受邀人一个独立实例（现有 FLH
版本、自己的数据库、密码、端口、域名），AI 默认关闭。

**哪些验过**：实例脚本有单测（假 docker）；登录、隔离、备份/恢复/删除在本机用本地编译的进程演练过
（[记录](validation/INVITE-DRILL-20261201.md)）。**没有验过**：真实 docker（构建、启动、网络）、nginx、
Cloudflare Tunnel、TLS、systemd、logrotate。下面标“未实测”的步骤第一次做时请逐条看输出。

命令都在仓库根目录运行，除非写明。`inv` 指 `python3 -B scripts/invite/flh_invite.py`（可以
`alias inv='python3 -B scripts/invite/flh_invite.py'`）。

## 0. 总览

| 步 | 做什么 | 要 root | 要登录外部服务 | 要花钱 |
|---|---|---|---|---|
| 1 | 决定、改隐私文字 | 否 | 否 | 否（找人看条款则可能） |
| 2 | 准备机器和代码副本 | 视情况（装包） | 否 | 否 |
| 3 | 建实例、启动 | 否（能用 docker 的账户） | 拉基础镜像和依赖要联网 | 否 |
| 4 | 本机检查、收紧代理地址 | 否 | 否 | 否 |
| 5 | nginx 和日志轮转 | **是** | 否 | 否 |
| 6 | Cloudflare Tunnel 和 DNS | **是**（服务和配置） | **Cloudflare、域名注册商** | 域名已有；Tunnel 用免费档（价格以官网为准） |
| 7 | 从外网验收 | 否 | 否 | 否 |
| 8 | 发邀请、发密码 | 否 | 你的聊天工具 | 否 |
| 9 | 定期备份和清理 | 否 | 异地存放处 | 异地存储可能收费 |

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
`--allow-ai`）。每个调用 docker 的命令前拒绝：软链接、数据目录或端口被改、override 被改。

## 4. 本机检查，收紧代理地址

```sh
python3 -B scripts/invite/probe.py http://127.0.0.1:<端口> --host flh-alice.vanquisher.world
```

最后一行应是 `probe: OK`。它先确认匿名读是 401，否则立刻停止、不发任何写请求。

**`FLH_AUTH_TRUSTED_PROXIES` 填什么**：填“应用看到的、反向代理的来源地址”。nginx 在宿主机上连接
回环端口时，容器看到的通常是该实例 Compose 网络的网关地址（**推断，未实测**）：

```sh
docker network inspect flh-invite-alice_default --format '{{(index .IPAM.Config 0).Gateway}}'
```

把 `settings.env` 里那一行改成 `FLH_AUTH_TRUSTED_PROXIES=<网关>/32`，再 `inv up alice`。默认值
`172.16.0.0/12` 较宽；如果网关不在这个范围（例如 `192.168.x.x`），**默认值无效**：所有访客被算作
同一个来源，任何人连错 5 次密码就会让受邀人一分钟登不进去（本地进程演练里复现过）。第 7 步要实测。
`docker compose down` 后网络会重建，网关可能变化，要重新核对。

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

- [ ] 浏览器能用 alice 的密码登录，记一条问题，刷新后还在。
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

### 备份

```sh
inv backup all          # 每个实例停几秒；备份在 ~/flh-invite/<名字>/data.backups/
```

没有自动备份。要定时就在你自己的 crontab/systemd timer 里调用这条命令（脚本不安装任何定时任务），
频率和保留天数与隐私说明一致，并把备份**加密后**拷到另一台机器。每份异地副本记在清单里（谁、哪天、
放在哪），否则下面“删除请求”一节没法兑现。

清理满 14 天的本机备份（先只列出，看过再删；确认每个实例至少还有一份新的）：

```sh
find ~/flh-invite -path '*/data.backups/flh-*' -prune -mtime +13 -print           # 满 14 天的
find ~/flh-invite -path '*/data.backups/flh-*' -prune -mtime +13 -exec rm -r -- {} +
ls -d ~/flh-invite/*/data.before-restore-* ~/flh-invite/*/data.restore-* 2>/dev/null   # 恢复留下的副本，也含内容
```

### 恢复

```sh
inv restore alice ~/flh-invite/alice/data.backups/flh-<时间>
```

只接受这个实例自己目录里的备份（防止把别人的数据恢复给他）。异地副本要先拷回该目录，**拷之前核对
是谁的**。原数据保留在 `data.before-restore-<时间>`，确认无误后删除。恢复后受邀人要重新登录。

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
2. 停掉并归档，再彻底删除（两次都要二次确认）：

```sh
inv remove alice        # 停服务，移到 removed/，列出备份位置
inv purge alice         # 删除数据库、备份、恢复残留、密码
```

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

## 12. 这一阶段不提供

账户和邀请码、自助改密码、单条记录删除、自动备份、用量限额、监控告警。超过大约 10 人再考虑单进程
多账户的版本。
