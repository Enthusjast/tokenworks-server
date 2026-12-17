# 词元工坊 v1 服务端操作手册

让词元工坊与 Claude Desktop 共用同一套登录和配置下发。共三处改动：OIDC Broker、ai-bootstrap、LiteLLM 网关。每一步都有核对方法和回退办法。

> 下文的 `tokenworks` 是示例客户端 ID，可以换成你们自己的命名，但三处必须一致：Broker 的 `CLIENTS_JSON`、bootstrap 的 `DESKTOP_CLIENT_ID`、词元工坊签名配置中的 `clientId`。
> 所有 `.env` 取值以线上实际文件为准；下面只写需要新增或确认的项。

---

## 0. 改动前

> 线上两个服务都由 `~/nginx/docker-compose.yaml` 管理（网络 `nginx_default`、Broker 签名私钥 secret、`oidc-roster:/data` 数据卷都写在里面）。**只用 compose 重建，不要手写 `docker run`**：漏掉私钥会导致所有客户端登录失败（`FileNotFoundError: /run/secrets/oidc-signing.pem`），漏掉网络会导致 502。重建后执行 `docker exec nginx nginx -s reload`（nginx 在加载配置时解析容器名）。

1. 备份两个服务当前的 `.env`：

   ```bash
   cp .env .env.bak-$(date +%Y%m%d)
   ```

2. 记下两个服务当前的镜像 ID（`docker images`），用于回退。

3. 确认 Claude Desktop 目前能正常登录并对话，作为改动后的对照。

---

## 1. OIDC Broker（oidc-proxy）

### 1.1 登记词元工坊客户端

在 `.env` 的 `CLIENTS_JSON` 数组末尾追加一项（保留现有的 `claude` 等条目）：

```json
{"client_id":"tokenworks","auth_method":"none","scopes":["openid","profile","email","offline_access"]}
```

- `auth_method: none` 表示本机公开客户端，由 PKCE 保证安全，**不要**配置 secret。
- 不需要写 `redirect_uris`：词元工坊每次登录用随机回环端口，依靠下面的全局放行规则。

### 1.2 确认已有配置

| 变量 | 要求 | 原因 |
| --- | --- | --- |
| `DOWNSTREAM_REDIRECT_ALLOW_ANY_LOOPBACK_PORT` | `true` | 词元工坊回调端口随机 |
| `JWT_PASSTHROUGH_CLAIMS` | 包含 `ryzxztdm` | bootstrap 用它判断在校状态 |

### 1.3 重启

`CLIENTS_JSON` 必须是合法 JSON，改完先校验：

```bash
python3 -c "import json;[print(len(json.loads(l.split('=',1)[1].strip().strip(\"'\"))),'clients ok') for l in open('.env') if l.startswith('CLIENTS_JSON=')]"
cd ~/nginx && docker compose up -d --build oidc-proxy && docker exec nginx nginx -s reload
```

### 1.4 核对

```bash
curl -s https://id.ustc.edu.cn/oidc/healthz
curl -s https://id.ustc.edu.cn/oidc/.well-known/openid-configuration \
  | python3 -m json.tool | grep -E '"issuer"|refresh_token|S256|authorization_response_iss'
```

应看到：
- `issuer` 为 `https://id.ustc.edu.cn/oidc`（与词元工坊配置逐字一致）
- `grant_types_supported` 含 `refresh_token`
- `code_challenge_methods_supported` 含 `S256`
- `authorization_response_iss_parameter_supported: true`

**回退**：恢复 `.env.bak-*`，按 1.3 重启。

### 1.4.1 续期重试宽限（2026-10-27）

轮换响应没送达时，客户端会拿上一枚 refresh 重试。不开宽限时 Broker 按重用吊销整个 grant，用户只能重新登录（0.2.104「每天要重新登录」即此）。oidc-proxy `36c2906` 起支持宽限：

```bash
grep -q '^REFRESH_RETRY_GRACE_SECONDS=' oidc-proxy/.env || echo 'REFRESH_RETRY_GRACE_SECONDS=86400' >> oidc-proxy/.env
cd ~/nginx && docker compose up -d --build oidc-proxy && docker exec nginx nginx -s reload
```

核对（只看计数）：`docker logs --since 24h oidc-proxy 2>&1 | grep -oE 'refresh\.(retried|rejected) [^ ]*( reason=[a-z_]+)?' | sort | uniq -c`。`reason=reuse` 应明显下降，出现 `refresh.retried`。

### 1.5 issuer 从 `/doc/oidc` 迁到 `/oidc`（随 0.2.104 发布）

Broker 用 `ISSUER_ALIASES=https://id.ustc.edu.cn/oidc` 同时提供两个路径，从哪个路径登录就签发哪个 `iss`（见 oidc-proxy README「多 issuer 并行」）。

2026-10-24 决定：**新 issuer 跟 0.2.104 走，老版本继续用老 issuer**。做法是让 0.2.104 换一个配置源（§6）：

- 0.2.103 及更早：读旧源 `…/tokenworks-content/`，签名配置保持修订号 3、issuer `/doc/oidc`，**不再更新**。
- 0.2.104 起：读新源 `…/tokenworks-content/v2/`，签名配置 issuer `/oidc`。包里的 `edition/publisher/publisher-bootstrap*.json` 用 `migrateFrom` 声明旧源（EduWork `docs/PUBLISHER_BOOTSTRAP.md`「迁移旧配置源」）：升级后客户端先读出旧源的有效配置，再从新源下载、验签，完成后才启动 Host。issuer 变了，dsh-oidc 按 issuer 和 clientId 校验会话，会丢弃旧登录，所以**升级到 0.2.104 后每个用户都要重新登录一次**。

按以下顺序操作，不能颠倒：

1. **bootstrap 先接受新 issuer**：在 `.env` 里加 `OIDC_ISSUER_ALIASES=https://id.ustc.edu.cn/oidc`（`OIDC_ISSUER` 不改），按 2.3 重建。核对：旧版本仍能取到配置。不先做这一步，0.2.104 登录后取配置会报 `invalid issuer`。
2. **服务器换新的同步脚本**：把 `deploy/sync-updates.sh`（支持 `content/v2/`）装到 `~/nginx/bin/`（§7.2）。nginx 的 `location ^~ /claude/tokenworks-content/` 已覆盖子目录，不用改。
3. **发布新源**：按 6.2 签名，产物放进 tokenworks-updates 的 `content/v2/`。先发 development（dev 包读它；**新源没发布前，0.2.104 dev 包无法完成首次配置下载**），验收后再发 stable。
4. **再分发 0.2.104**：stable 新源确认能取到后，才发布正式版。发版说明和 bootstrap 公告写明「升级后需重新登录一次」。
5. **核对**：Broker 日志里 0.2.104 的 `token` 事件带 `iss=/oidc`；bootstrap 审计里取配置成功率不下降；旧版本用户不受影响。
6. **收尾**：旧版本用户基本升级完、并且超过 refresh 的绝对有效期（默认 30 天）后，再把 bootstrap 的 `OIDC_ISSUER` 和 `JWKS_URI` 换成 `/oidc`、删掉别名，Broker 调换主 issuer 与别名。在此之前**别名必须一直保留**，旧源也不能撤。Claude Desktop、qoder 等其他客户端也要先迁完。

**回退**：0.2.104 出问题时，给新源签发一版 issuer 为 `/doc/oidc` 的配置（修订号继续往上加）即可，用户再登录一次；旧源和旧版本一直不受影响。

MCP 客户端还需要主机根路径下的 `/.well-known/oauth-authorization-server/oidc`。截至 2026-10-23，这个路径返回 404，要等 `id.ustc.edu.cn` 根部的 nginx 加上转发。词元工坊不需要它，因为 dsh-oidc 读的是 `/oidc/.well-known/openid-configuration`。

---

## 2. ai-bootstrap

### 2.1 合并代码

在 GitLab 合并 `feat/desktop-client-allowlist` 到 `main`：

https://git.ustc.edu.cn/wangfeng/ai-bootstrap/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fdesktop-client-allowlist

改动内容：`DESKTOP_CLIENT_ID` 支持逗号分隔的多个客户端；成功下发的审计日志记录客户端 ID。单个取值的行为与原来完全一致。

### 2.2 修改 `.env`

| 变量 | 取值 | 说明 |
| --- | --- | --- |
| `DESKTOP_CLIENT_ID` | `claude,tokenworks` | 换成 Broker 里两个客户端的实际 ID。若线上此项原本为空（不校验），词元工坊不改也能用，但仍建议设置，审计才能区分客户端 |
| `ENVIRONMENT` | `production`（2026-11-29 起） | 生产模式在启动时拒绝固定 Key 和不合格的审计盐。此前为下发固定 Key 保持 `development` |
| `ALLOW_FIXED_GATEWAY_KEY` | `false`（2026-11-29 起，在 `config/config.toml`） | 不再下发固定 Key，`.env` 也不设 `GATEWAY_API_KEY`；词元工坊等 `LLM_KEY_CLIENTS` 里的客户端拿个人 Key |
| `CONFIG_TTL_SECONDS` | 建议 `3600` | 配置最长 1 小时重拉一次；换 Key 后所有客户端 1 小时内更新 |
| `GATEWAY_TOKEN_TTL_SECONDS` | 建议 `3600` | 同上，决定下发的 `expiresAt` |

以下项保持不变即可（issuer 迁移见 1.5）：`TOKEN_VALIDATION_MODE=jwt`、`OIDC_ISSUER`、`JWKS_URI`、`RESOURCE_AUDIENCE`、`AUTHZ_MODE=claim`、`AUTHZ_CLAIM=ryzxztdm`、`AUTHZ_ALLOWED_VALUES=10`。

### 2.3 重新构建并启动

```bash
cd ~/nginx/ai-bootstrap && git pull --ff-only
cd ~/nginx && docker compose up -d --build ai-bootstrap && docker exec nginx nginx -s reload
docker exec ai-bootstrap grep -c desktop_client_ids /app/app/config.py   # >0 表示新代码已生效
```

### 2.4 核对

```bash
curl -s https://id.ustc.edu.cn/doc/claude/healthz          # {"status":"ok"}
curl -s -o /dev/null -w '%{http_code}\n' https://id.ustc.edu.cn/ai/api/v1/bootstrap   # 401（未带令牌）
curl -s -o /dev/null -w '%{http_code}\n' https://id.ustc.edu.cn/doc/claude/bootstrap   # 401（旧地址，0.2.105 及更早在用；下线条件见 ops/MIGRATION-201.md「什么时候整体下线」）
docker logs --tail 20 ai-bootstrap
```

用 Claude Desktop 重新登录一次，确认仍能对话；日志中应出现：

```json
{"event": "bootstrap", "result": "ok", "sub_hash": "…", "client_id": "claude"}
```

词元工坊登录后，同样的日志中 `client_id` 为 `tokenworks`。若词元工坊得到 401 且日志为 `unexpected client_id`，说明 `DESKTOP_CLIENT_ID` 未包含它。

### 2.5 模型列表：默认模型与上下文长度

词元工坊的模型列表、显示名称、默认模型和上下文长度都以 bootstrap 的 `inferenceModels` 为准：

```json
"inferenceModels": [
  { "name": "qwen-3.8-flash-next", "labelOverride": "Qwen 3.8 Flash Next", "isFamilyDefault": true, "contextWindow": 1000000 },
  { "name": "deepseek-v4.1-flash", "labelOverride": "DeepSeek v4.1 Flash", "contextWindow": 1000000 }
]
```

- `isFamilyDefault`：默认模型，只标一项（与 Claude 的字段相同）。不标时取第一项。用户自己选过别的学校模型则保留其选择；仍停在旧默认上的用户，改了默认会跟着切换。
- `contextWindow`（可选 `maxOutputTokens`）：词元工坊的扩展字段，Claude Desktop 会忽略。也可以写 `"supports1m": true`，等同 100 万。都不写时按发行版内置目录，目录里也没有则用 DSH 的保守默认值。

**回退**：恢复 `.env.bak-*` 并 `git checkout` 旧提交，再按 2.3 用 compose 重建。旧版本只认单个客户端，此时词元工坊会被拒绝，Claude Desktop 不受影响。

---

### 2.6 模型说明与输出额度

新客户端支持 `CLIENT_MODELS_JSON` 各模型条目的 `description`（短简介，最多 200 字符）和 `details`（完整说明，最多 4000 字符）；`contextWindow` 与 `maxOutputTokens` 用整数 token 数，不使用 `K`/`M` 字符串。示例字段：

```json
{"labelOverride":"Example model","description":"一句话简介","details":"完整说明与适用限制","contextWindow":262000,"maxOutputTokens":32768}
```

按负责人提供的六个模型与额度补齐文案的完整配置见 [CLIENT_MODELS_JSON 示例](examples/tokenworks-client-models.json)。该文件是 JSON 对象；写入环境变量时可压缩为一行。客户端同时内置相同文案作为兜底，实际下发的说明优先。

须确认实际 bootstrap 响应的 `inferenceModels` 保留以上字段：服务端若有白名单或模型序列化逻辑，需要同时支持新增说明字段。仅编辑环境变量不代表响应已包含它们；不要把含网关 Key 的完整响应贴入日志或 issue。当前本机没有服务端检出，本次客户端开发未修改或部署服务器。

客户端设置页列出学校模型并允许下调本机上下文；缺少明确输出上限时禁用下调。现有实现将 `maxOutputTokens` 映射为适配器的输出额度，同时影响压缩预留，因此大输出额度会提高本机上下文下限。按负责人提供的配置，384000、128000、32768 输出额度对应首版下限分别为 470213、214213、118981 tokens；这是锁定压缩策略下的客户端预算，不是对厂商模型容量的独立认证。

### 2.7 公告横幅、按用户限流与开户统计（2026-10-19 起）

详细说明见 ai-bootstrap README 的「运维：公告横幅、限流与开户统计」。

- **公告横幅**：`CLIENT_BANNERS_JSON` 按 client_id 单独下发，词元工坊显示为窗口底部通栏。全局的 `BANNER_TEXT` 留给 Claude Desktop（目前为下线通知）。

  ```env
  CLIENT_BANNERS_JSON={"<词元工坊 client_id>":{"text":"……","linkUrl":"https://……"}}
  ```

  - `{}` 表示该客户端不显示横幅。
  - 值不是合法 JSON 对象时服务拒绝启动，容器会反复重启（2026-10-19 曾因多写一个 `""` 条目出现过）。
  - 改完执行 `docker compose up -d ai-bootstrap`，客户端重启后生效。
- **按用户限流**：`RATE_LIMIT_PER_USER_PER_MINUTE`，默认 10，0 = 不限。这是在按 IP 的 `RATE_LIMIT_PER_MINUTE` 之外再加的一道，审计记 `rate_limited`。
- **未建档缓存**：`LLM_UNENROLLED_CACHE_SECONDS`，默认 60。审计 detail 记平台原始码，例如 `409 provision/user_not_registered`。
- **开户统计**：

  ```bash
  cd ~/nginx
  docker compose exec ai-bootstrap sh -c 'cat /data/audit/audit.jsonl*' \
    | python3 ai-bootstrap/tools/onboarding_report.py --since <日期> [--list]
  ```

  只看匿名 `sub_hash`，不还原具体用户。

## 3. LiteLLM 网关

为 bootstrap 下发的那把固定 Key 设置整体上限（固定 Key 风险的缓解措施，策略模型 §5）。在管理界面或通过 `/key/update` 设置：

| 字段 | 含义 |
| --- | --- |
| `rpm_limit` | 每分钟请求数上限 |
| `tpm_limit` | 每分钟 token 上限 |
| `max_parallel_requests` | 并发上限 |

取值按平台容量与额度规则确定。同时定好轮换周期：换 Key 时先生成新 Key、更新 bootstrap 的 `GATEWAY_API_KEY` 并重启，旧 Key 保留至少一个 `CONFIG_TTL_SECONDS` 再吊销。

另请确认：
- 网关未开启请求与响应正文落库（只保留元数据）。
- 代理不缓冲 SSE（流式输出逐字到达）。

---

## 4. 需要回传给词元工坊的信息

| 信息 | 用途 |
| --- | --- |
| 词元工坊在 Broker 的实际 `client_id` | 写入词元工坊签名配置 |
| 平台上每个模型的：上下文长度、最大输出长度、是否支持推理、是否支持图片输入 | 写入模型能力目录；未登记的模型按纯文本处理 |

---

## 5. 端到端验收（配置完成、词元工坊出包后）

用一个普通在校账号：

1. 打开词元工坊，从账户入口登录统一身份认证。
2. 模型菜单中出现"大模型公共服务平台"分组及平台模型。
3. 发送一条消息，收到流式回复。
4. bootstrap 日志出现 `client_id: tokenworks` 的成功记录。
5. 退出登录后，学校模型从菜单消失。
6. 用非在校账号登录：bootstrap 返回 403，模型不出现。

---

## 6. 签名配置源（0.2.0 起）

词元工坊安装包不带学校登录参数，首次启动从配置源下载签名配置并验签：0.2.104 起是 `https://id.ustc.edu.cn/doc/claude/tokenworks-content/v2/`，0.2.103 及更早是 `…/tokenworks-content/`（旧源，冻结在修订号 3，见 §1.5）（见 [edition/desktop/README.md](../edition/desktop/README.md)）。

### 6.1 nginx

内容放在 nginx 主机 `~/nginx/static/tokenworks-content/`（容器内 `/usr/share/nginx/html/tokenworks-content/`）。前置代理去掉了 `/doc`，所以在 `conf.d/id.ustc.edu.cn.conf` 中、`location /claude/` 之前加：

```nginx
location ^~ /claude/tokenworks-content/ {
        alias /usr/share/nginx/html/tokenworks-content/;
        default_type application/json;
        add_header Cache-Control "no-cache" always;
}
```

然后 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。

### 6.2 发布新配置

1. 在负责人 Mac 上提高 `content/plan.json` 的修订号，运行 `tools/release/sign-content.sh` 生成签名内容（私钥不离开本机）；正式版渠道另用 `CONTENT_CHANNEL=stable` 签一份。两个渠道用同一个修订号。
   私钥在登录钥匙串（账户 `tokenworks`、服务 `tokenworks-content-signing-key`），签名脚本取出后经管道交给签名程序，不写盘。每次签名时系统会弹窗要钥匙串密码，只点「允许」，不要点「始终允许」。
   清单带 365 天有效期（0.2.206 起的客户端检查，修订号 5 起必须有）。到期前即使配置没变，也要提高修订号重签一次续期：过期后新装的客户端和还没拿到这个修订号的客户端都不会采用它，已在用的照常使用。建议每次签完在日历上记下到期前一个月重签。签名配置里的地址只能是 `*.ustc.edu.cn` 下的 HTTPS，签名脚本和客户端都会拒绝别的地址。
2. 把 `bundles/` 下的内容包与 `<渠道>/latest.json` 复制到 tokenworks-updates 仓库的 `content/v2/bundles/`、`content/v2/<渠道>/latest.json`（新源；`content/` 顶层是旧源，不再改动），提交并推送 main。签名脚本按包里 `publisher-bootstrap.json` 的 `baseURL` 生成内容包地址，所以签出来的就是 v2 地址。服务器的同步任务（§7）先校验清单的渠道、内容包的大小与 SHA-256，再先放内容包、最后换清单，1 分钟内生效。

**私钥导入钥匙串（一次性，2026-11-28 起）**：私钥原来是文件 `~/.tokenworks/content-signing.pem`，本机任何程序都能读。改放钥匙串，并且不信任任何程序（`-T ""`），每次读取都要经你同意：

```bash
node -e 'const k=require("crypto").createPrivateKey(require("fs").readFileSync(process.argv[1])).export({type:"pkcs8",format:"der"}).toString("base64");process.stdout.write(`add-generic-password -a tokenworks -s tokenworks-content-signing-key -l "TokenWorks content signing key" -T "" -w ${k}\n`)' ~/.tokenworks/content-signing.pem | security -i
security set-generic-password-partition-list -a tokenworks -s tokenworks-content-signing-key -S "apple:"
```

命令经管道交给 `security` 的交互模式，私钥不进剪贴板，也不出现在进程列表里。第二条（要输一次登录密码）把这一项的分区改成只认苹果自己的应用：`security` 建的项默认带 `apple-tool:` 分区，命令行工具读它不弹窗，等于 `-T ""` 没起作用（2026-11-28 实测：改前不弹窗，改后每次弹窗要密码）。不要用 `-w` 提示后手动粘贴：终端处理粘贴时可能把内容换成几个控制字符（2026-11-28 实际遇到过，存进去的只有 6 个字符）。核对：`security find-generic-password -a tokenworks -s tokenworks-content-signing-key -w >/dev/null` 应当弹窗要登录密码，点「允许」，不要点「始终允许」（点了会把分区加回去、以后不再弹窗）；不弹窗说明访问控制没设上，`security delete-generic-password -a tokenworks -s tokenworks-content-signing-key` 删掉重新导入）。确认私钥文件已有离线备份、用钥匙串签过一次之后，删掉 `~/.tokenworks/content-signing.pem`。

### 6.3 核对

```bash
curl -s https://id.ustc.edu.cn/doc/claude/tokenworks-content/v2/development/latest.json | python3 -m json.tool | head
curl -sI https://id.ustc.edu.cn/doc/claude/tokenworks-content/v2/development/latest.json | grep -i -E 'content-type|cache-control'
```

应为 `application/json` 与 `no-cache`，内容包的 SHA-256 与 `latest.json` 中记录的一致。

**回退**：在 tokenworks-updates 仓库放回上一版 `content/v2/<渠道>/latest.json` 并推送（旧内容包保留不删）。注意客户端不接受比已安装修订号更低的内容，回退实际应签发更高修订号的旧配置。

## 7. 软件更新源（0.2.0 起）

正式版客户端从 `https://id.ustc.edu.cn/doc/claude/tokenworks-updates/stable/` 检查更新：Windows 读 `latest-windows-amd64.json` 并核对签名 `latest-windows-amd64.json.sig`，Mac（Sparkle）读 `appcast.xml`。清单与 `.sha256` 由 nginx 提供，安装包按跳转表 302 到科大云盘分享下载地址。内容来自 tokenworks-updates 仓库，由定时任务同步，不手工修改服务器上的文件。

0.2.5 已于 2026-10-04 发布；当日核对公开 Windows 清单与 Mac appcast 都返回 0.2.5，包含 0.2.4 基线差异包记录，完整更新包继续保留。更新源 main 的发布提交为 `d0b5380`。这是公开源核对，不证明所有客户端都已完成升级，也不证明服务器已安装新版同步脚本；后者仍按 §7.2 单独检查。

### 7.1 nginx

1. 跳转表键是完整路径，超过默认的 64 字节哈希桶，须加大（缺了这一步 `nginx -t` 报 `could not build map_hash`，同步脚本恢复旧表并停止，客户端看到 404）：

   ```bash
   echo 'map_hash_bucket_size 256;' > ~/nginx/conf.d/00-map-hash-bucket.conf
   ```

2. 在 `conf.d/id.ustc.edu.cn.conf` 中、`location /claude/` 之前加（跳转表 `tokenworks-updates-map.conf` 由同步脚本放到 `conf.d/`）：

   ```nginx
   location ^~ /claude/tokenworks-updates/ {
           if ($tokenworks_update_redirect) { return 302 $tokenworks_update_redirect; }
           alias /usr/share/nginx/html/tokenworks-updates/;
           add_header Cache-Control "no-cache" always;
   }
   ```

   静态文件在主机 `~/nginx/static/tokenworks-updates/`（容器内 `/usr/share/nginx/html/tokenworks-updates/`）。

### 7.2 定时同步

1. 用只读 SSH 部署密钥克隆 tokenworks-updates 到 `~/nginx/tokenworks-updates`：`git clone git@git.ustc.edu.cn:wangfeng/tokenworks-updates.git`。部署密钥在 GitLab「设置 → 仓库 → 部署密钥」添加 nginx 主机的公钥，不勾写权限；同一把公钥可在另一个项目的部署密钥页「启用」。部署令牌会到期，到期后 git 会删掉保存的凭据，同步静默停止（2026-10-29 发 0.2.106 时发现同步已因此中断），所以改用不过期的部署密钥。
2. 安装同步脚本（更新脚本时同样操作）：

   ```bash
   git -C ~/nginx/tokenworks-updates fetch -q origin main
   git -C ~/nginx/tokenworks-updates show origin/main:deploy/sync-updates.sh > /tmp/sync-updates.sh
   install -m 755 /tmp/sync-updates.sh ~/nginx/bin/sync-updates.sh
   ```

3. `crontab -e` 加：

   ```
   * * * * * $HOME/nginx/bin/sync-updates.sh >> $HOME/nginx/logs/tokenworks-updates-sync.log 2>&1
   ```

脚本先运行仓库中的 `deploy/validate-update-map.py`（服务器需 Python 3），比较候选与已部署跳转表；已发布下载路径不得删除或改指向。校验失败时不更新任何静态文件或清单。回滚只调整最新清单，旧下载路径仍须保留。首次部署没有旧表时只检查候选格式。

通过后先放 `.sha256` → 换跳转表并 `nginx -t`、reload（失败恢复旧表）→ 最后换 Windows 清单及对应 `.sig`、`appcast.xml`。新脚本与校验器必须同一提交进入更新源仓库，再按上面的安装步骤更新服务器脚本；仅推送发行仓库不会更新服务器已安装脚本。推送后不想等，可直接运行 `~/nginx/bin/sync-updates.sh`。

### 7.3 核对

```bash
B=https://id.ustc.edu.cn/doc/claude/tokenworks-updates/stable
curl -s $B/latest-windows-amd64.json | python3 -m json.tool | head
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $B/<版本>/TokenWorks-<版本>-windows-x64-electron.zip
tail ~/nginx/logs/tokenworks-updates-sync.log     # 在 nginx 主机上
```

版本与差异记录可只输出非敏感字段，避免把云盘直链或令牌贴到日志：

```bash
curl -fsS "$B/latest-windows-amd64.json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["version"], sum(len(a.get("deltas", [])) for a in d["artifacts"]))'
curl -fsS "$B/appcast.xml" | python3 -c 'import xml.etree.ElementTree as E,sys; r=E.fromstring(sys.stdin.read()); print([i.findtext("title") for i in r.findall(".//item")]); print("deltas", len(r.findall(".//{http://www.andymatuschak.org/xml-namespaces/sparkle}deltas/enclosure")))'
```

清单为 200，安装包为 302 且指向 `https://pan.ustc.edu.cn/seafile/seafhttp/f/…/`。

**回退**：在 tokenworks-updates 用 `git revert` 把 `latest-windows-amd64.json`（连同 `.sig`）/ `appcast.xml` 改回上一版并推送，清单与签名必须配对；跳转行与旧版本目录保留不删。

### 7.4 固定安装包下载入口

状态：已上线。新底座由 `ci/release-desktop.sh` 在设 `SWITCH_DOWNLOADS=1` 时更新（见 [MIGRATION-201.md](ops/MIGRATION-201.md)）；2026-10-14 随 0.2.12 发布，三条地址均 302 到 0.2.12 安装文件（文件名与大小已核对）。

| 平台 | 长期公开地址 |
| --- | --- |
| macOS（Apple 芯片） | https://id.ustc.edu.cn/tokenworks/download/TokenWorks-macos-arm64.dmg |
| Windows x64 | https://id.ustc.edu.cn/tokenworks/download/TokenWorks-windows-x64-setup.exe |
| Linux x64 | https://id.ustc.edu.cn/tokenworks/download/TokenWorks-linux-x64.AppImage |

这三条路径返回 302 到科大云盘安装文件；沿用 §7.1 的 `Cache-Control: no-cache`，不使用会长期缓存的 301。2026-10-14 起对外公布 `/tokenworks/download/` 地址（见 §7.5）；旧地址 `https://id.ustc.edu.cn/doc/claude/tokenworks-updates/stable/download/…` 指向同一跳转表，继续有效。Mac 是 DMG、Windows 是安装 EXE，不能用在线更新 ZIP 代替。Mac Intel 暂未提供入口。

`ci/release-desktop.sh` 带 `SWITCH_DOWNLOADS=1` 时更新本次已有安装文件的入口，未出包的平台保留此前链接；内测版不改变入口。也可单独调用 `node tools/release/update-downloads.mjs <更新源仓库> <正式版本> '<文件名>=<云盘地址>' ...`，它不签名、不提交、不推送。安装文件链接取自已发布页附件，不能根据更新 ZIP 链接推测。

首次上线：把发行仓 `deploy/validate-update-map.py` 与 `deploy/sync-updates.sh` 同步进更新源，连同三条跳转行一起提交；负责人推送更新源 main 后，定时任务约一分钟生效。当前已安装同步脚本的路径格式校验兼容这些入口，校验器会从新提交读取；若服务器脚本与仓库副本不一致，按 §7.2 重装同步脚本。既有 nginx location 无需新增配置。

校验器仅允许上述三条固定入口改变目标，不允许删除入口；其余已发布版本路径仍不得删除或改指向。回滚入口时修改别名目标即可；公开入口没有独立更新签名，下载后仍应核对安装包的系统代码签名或对应发布页 SHA-256。

上线后逐个平台核对（不下载整个安装包）：

```bash
B=https://id.ustc.edu.cn/tokenworks/download
for f in TokenWorks-macos-arm64.dmg TokenWorks-windows-x64-setup.exe TokenWorks-linux-x64.AppImage; do
  curl -sS -D - -o /dev/null "$B/$f"
done
```

应返回 302、正确的 `Location` 和 `Cache-Control: no-cache`；另核对云盘目标仍有效、文件名及大小与发布附件一致，再对外发布上述地址。链接维护可以独立于客户端发版执行。


### 7.5 `/tokenworks/` 新地址（2026-10-14 起）

前置代理把 `https://id.ustc.edu.cn/tokenworks/` 单独转到本机并保留前缀。下载与更新改用：

| 用途 | 新地址 | 对应的旧地址（继续有效） |
| --- | --- | --- |
| 更新源 | `https://id.ustc.edu.cn/tokenworks/updates/` | `https://id.ustc.edu.cn/doc/claude/tokenworks-updates/` |
| 固定安装包 | `https://id.ustc.edu.cn/tokenworks/download/<文件名>` | `…/tokenworks-updates/stable/download/<文件名>` |

新地址只是在 nginx 内部改写到旧路径，复用同一份静态文件、同一张跳转表和同一套同步脚本，tokenworks-updates 仓库不用改。Linux 清单按两个前缀各写一份；客户端比对清单里的 zsync 地址与安装包内地址时忽略前缀，因为两者指向同一个更新源，清单仍须用唯一的签名私钥验签。在 `conf.d/id.ustc.edu.cn.conf` 中加（与 §9 发布页的 `location ^~ /tokenworks/` 并存，较长的前缀优先匹配）：

```nginx
location ^~ /tokenworks/updates/ {
        rewrite ^/tokenworks/updates/(.*)$ /claude/tokenworks-updates/$1 last;
}
location ^~ /tokenworks/download/ {
        rewrite ^/tokenworks/download/(.*)$ /claude/tokenworks-updates/stable/download/$1 last;
}
```

旧更新源（`/tokenworks/updates/`，0.2.109 及更早）自 0.2.201 起冻结，写它的 `ci/release.sh` 和 `tools/update-source.mjs` 已于 2026-12-15 删除，需要时从 git 历史取回。下面几段只说明已发布清单的结构。

Windows 清单带 `expiresAt`（发布起 365 天）。一年内没有新的正式版时，重新发布当前版本续期；过期后客户端只提示清单已过期，不影响使用。

Windows 清单例外：Windows 更新器只接受与清单同前缀的下载地址，所以旧发布脚本另写一份新前缀的清单到 `static/<渠道>/tokenworks/`。新地址的 Windows 清单要指向它（`location =` 优先于 `^~`）。Linux 同理：0.2.13 起安装包内置新前缀的 zsync 地址，客户端要求清单的 `zsyncUrl` 与之逐字相同，所以 Linux 也有一份新前缀清单（2026-10-26 补上，此前 0.2.13+ 的 Linux 客户端每次更新都报「zsync 地址不一致」）：

```nginx
location = /tokenworks/updates/stable/latest-windows-amd64.json { rewrite ^ /claude/tokenworks-updates/stable/tokenworks/latest-windows-amd64.json last; }
location = /tokenworks/updates/stable/latest-windows-amd64.json.sig { rewrite ^ /claude/tokenworks-updates/stable/tokenworks/latest-windows-amd64.json.sig last; }
location = /tokenworks/updates/development/latest-windows-amd64.json { rewrite ^ /claude/tokenworks-updates/development/tokenworks/latest-windows-amd64.json last; }
location = /tokenworks/updates/development/latest-windows-amd64.json.sig { rewrite ^ /claude/tokenworks-updates/development/tokenworks/latest-windows-amd64.json.sig last; }
location = /tokenworks/updates/stable/latest-linux-x64.json { rewrite ^ /claude/tokenworks-updates/stable/tokenworks/latest-linux-x64.json last; }
location = /tokenworks/updates/stable/latest-linux-x64.json.sig { rewrite ^ /claude/tokenworks-updates/stable/tokenworks/latest-linux-x64.json.sig last; }
```

然后 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。

**兼容要求**：

- 旧地址永久保留：0.2.12 及更早的客户端写死了旧的清单、appcast 与 zsync 地址。
- 0.2.13 起安装包内的清单地址（`edition/desktop/mac-updates.json`、`linux-updates.json`、`publisher-bootstrap.json` 的 `updates.manifestURL`）改为新地址，必须先完成上面的 nginx 配置并核对，再发 0.2.13。
- 清单里的下载地址（旧发布脚本写的 `base`、AppImage 内嵌的文件地址）仍写旧前缀：0.2.12 及更早的 Linux 客户端只接受旧前缀，新的 Linux、Mac 客户端两种都接受。Windows 不行：0.2.13 起的 Windows 客户端只接受新前缀，0.2.12 及更早只接受旧前缀，因此按前缀各发一份清单（见上）。0.2.101 发布时漏了这一点，0.2.13 在线更新报「release artifact URL is outside the trusted edition release prefix」。

核对：

```bash
curl -s https://id.ustc.edu.cn/tokenworks/updates/stable/latest-linux-x64.json | head -5
curl -sI https://id.ustc.edu.cn/tokenworks/updates/stable/appcast.xml | head -1                     # 200
curl -sI https://id.ustc.edu.cn/tokenworks/download/TokenWorks-macos-arm64.dmg | grep -i location   # 云盘地址
```

### 7.6 新底座更新源 `/tokenworks/desktop/`（0.2.201 起）

> 0.2.206 起客户端改读 `https://tokenworks.ustc.edu.cn/desktop/`，本节的 id 地址保留给 0.2.205 及更早的客户端，两边并行发布，见 [ops/UPDATES-SERVER.md](ops/UPDATES-SERVER.md)「2026-11-30」。

状态：2026-11-13 已上线：nginx 已加下面的改写（改前备份 `conf.d/id.ustc.edu.cn.conf.bak-<时间>`），同步脚本已重装为更新源 `4afcc49` 的版本（旧版备份 `bin/sync-updates.sh.bak-<时间>`）。发 201 之前新地址返回 404，属正常。新底座（`edition/publisher/desktop-updates.json`）从 `https://id.ustc.edu.cn/tokenworks/desktop/stable/` 取更新：Windows 读签名清单 `latest-windows-amd64.json` 与 `.sig`，Mac 读 `mac-arm64/stable-mac.yml`，Linux 读 `linux-x64/stable-linux.yml`。文件在 tokenworks-updates 的 `static/desktop/`，由 `ci/release-desktop.sh` 写入；安装包、更新 zip 和 blockmap 与旧源一样按跳转表 302 到科大云盘。旧地址 `/tokenworks/updates/` 不变，109 及更早的更新器读不到新源。

1. 重装同步脚本（§7.2 第 2 步）：新版脚本允许 `desktop/` 前缀的跳转行，并把 `stable-*.yml` 与更新清单一起放到最后替换。脚本和校验器随第一次 `ci/release-desktop.sh` 的提交进入更新源。
2. 在 `conf.d/id.ustc.edu.cn.conf` 中加（与 §7.5、§9 的 `/tokenworks/` 各段并存，较长的前缀优先匹配）：

   ```nginx
   location ^~ /tokenworks/desktop/ {
           rewrite ^/tokenworks/desktop/(.*)$ /claude/tokenworks-updates/desktop/$1 last;
   }
   ```

   改写后由 §7.1 的 `location ^~ /claude/tokenworks-updates/` 处理：跳转表按改写后的路径匹配，静态文件同样不缓存。然后 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。

核对（推送 201 的更新源之后）：

```bash
B=https://id.ustc.edu.cn/tokenworks/desktop/stable
curl -s $B/latest-windows-amd64.json | python3 -m json.tool | head
curl -s $B/mac-arm64/stable-mac.yml | head -3
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $B/0.2.201/TokenWorks-0.2.201-win-x64.exe
```

清单和 yml 返回 200，安装包返回 302 到 `https://pan.ustc.edu.cn/seafile/seafhttp/f/…/`。

## 8. 校园网检测（0.2.3 起）

学校模型网关只对校园网（含 iWAN 校园网隧道）开放。客户端左下角按 `https://id.ustc.edu.cn/doc/claude/netcheck` 的结果显示「校园网」或「非校园网 · 请连接 iWAN 校园网隧道」；模型请求超时或连不上且确认在校外时，错误信息后也会补这句提示。返回 `{"campus":1}` 或 `{"campus":0}`，不回显 IP；检测地址连不上时客户端显示「网络检测中」，不下结论。

### 8.1 nginx

1. 地址段写在单独的 `~/nginx/conf.d/tokenworks-campus.conf`（http 级）。按前置代理传来的 `X-Real-IP` 判断（与访问日志中 `real=` 相同）：

   ```nginx
   # 校园网（含 iWAN 地址池）地址段；其余视为校外。
   geo $http_x_real_ip $tokenworks_campus {
       default 0;
       # 202.38.64.0/19 1;
   }
   ```

2. 在 `conf.d/id.ustc.edu.cn.conf` 中、`location /claude/` 之前加。客户端页面从本机地址请求，需要 CORS：

   ```nginx
   location = /claude/netcheck {
           default_type application/json;
           add_header Cache-Control "no-store" always;
           add_header Access-Control-Allow-Origin "*" always;
           return 200 '{"campus":$tokenworks_campus}\n';
   }
   ```

3. `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。

`X-Real-IP` 必须由前置代理覆盖写入，而不是透传客户端发来的值，否则校外用户可以伪造。这只影响提示，不影响访问控制。

### 8.2 核对

```bash
curl -s https://id.ustc.edu.cn/doc/claude/netcheck
```

在校内、连 iWAN 的校外、不连 iWAN 的校外各试一次，分别应为 1、1、0。iWAN 若只把部分校内地址走隧道，还要确认连上 iWAN 后访问 `id.ustc.edu.cn` 与 `api.llm.ustc.edu.cn` 的来源地址都落在上面的地址段内，否则状态与实际可用性不一致。

## 9. 发布页（2026-10-14 起；2026-11-30 起在 tokenworks.ustc.edu.cn）

对外介绍与下载页，源文件在本仓库 `site/tokenworks/`：首页 `index.html`（手写），使用教程的网站副本 `guide/`，以及由 `docs/releases/X.Y.Z.md` 生成的更新说明 `releases/`（git.ustc.edu.cn 对外不可浏览，更新说明只能放在这里；「验证范围」等内部记录不生成，指向仓库文档和 GitLab 的链接只留文字）。改了教程或发布说明后运行 `site/build.sh`：`tools/site/build-site-guide.mjs` 复制教程并只在网站副本顶部加回首页的顶栏，`tools/site/build-site-releases.mjs` 生成更新说明；提交后再按 §9.2 部署。

纯静态页面。正式版下载按钮用 §7.4 的固定入口（仍在 id.ustc.edu.cn）；版本号由页面读本站 `/desktop/stable/latest-windows-amd64.json` 显示，每夜构建版读 `/desktop/nightly/…`，日活读 `dau.json`，读不到时分别保留页面写的版本、隐藏每夜构建版和日活。发新版时：「新版亮点」标题和默认版本号改成新版本，在最前面加一张新卡片、删掉最旧的一张（首页只放最近三个版本）。CI 的 `tools/release/check-release-docs.mjs` 核对标题、`<span id="ver">` 和 `releases/<版本>.html` 链接，以及 `guide/`、`releases/` 与重新生成的结果一致。

### 9.1 地址与 nginx

| 地址 | 现状 |
| --- | --- |
| `https://tokenworks.ustc.edu.cn/` | 发布页本体。tw 服务器（`ssh tw`，端口 211，登录用户 `ubuntu`，2026-12-07 起禁止 root 登录，要 root 时 `sudo -i`）`/root/nginx/conf.d/30-tokenworks.conf` 的 `location /`，文件在 `/root/nginx/static/tokenworks/`（容器内 `/usr/share/nginx/html/tokenworks/`） |
| `https://id.ustc.edu.cn/tokenworks/`、`…/tokenworks/guide/` 等 | 301 到 tokenworks.ustc.edu.cn 的同名路径。`/tokenworks/download/`、`/tokenworks/desktop/`、`/tokenworks/updates/` 不跳转，照旧服务（§7） |

同一个 tw 站点上还有手机版的 `/privacy`、`/support`、`/.well-known/*` 和登录回调兜底页，以及桌面更新源 `/desktop/`（docs/ops/UPDATES-SERVER.md「2026-11-30」）；`30-tokenworks.conf` 的源文件在 tokenworks-mobile 仓库 `server/login-setup/tokenworks.ustc.edu.cn.nginx.conf`，两边一起改。tw 上的 `/dau.json` 和旧路径 `/tokenworks/desktop/` 反代到 id.ustc.edu.cn。

### 9.2 部署与更新

tw 上**没有**定时同步，由负责人手工部署 `main` 上的 `site/tokenworks/`（2026-12-01 核对时，线上 `.deployed-commit` 是 dev 上的 `d76d9ccc`）。发版合并到 `main` 后，在本机仓库检出里执行：

```bash
git fetch -q origin main
C=$(git rev-parse --short=8 origin/main)
git archive origin/main site/tokenworks | ssh tw 'rm -rf ~/stage-site && mkdir ~/stage-site && tar -x -C ~/stage-site'
ssh -t tw "sudo rsync -a --delete --chown=root:root ~ubuntu/stage-site/site/tokenworks/ /root/nginx/static/tokenworks/ && echo $C | sudo tee /root/nginx/static/tokenworks/.deployed-commit >/dev/null && rm -rf ~/stage-site"
```

2026-12-07 起 tw 禁止 root 登录（等保整改），所以分两步：第一步把文件传到 ubuntu 的家目录，不需要口令；第二步用 sudo 放到位，要输入 ubuntu 的口令，只能由负责人执行。不要为了省事给 ubuntu 配免口令 sudo，也不要把它加进 docker 组，这两种做法都等于恢复了 root 登录。

只换静态文件不需要 reload；改了 nginx 配置才执行 `docker exec nginx nginx -t && docker exec nginx nginx -s reload`。要改成定时同步，参照 §7.2 的部署密钥做法在 tw 上稀疏检出本仓库 `site/tokenworks/`，由负责人决定后再加。

2026-11-30 前页面在 id.ustc.edu.cn 的 nginx 主机上（`~/nginx/static/tokenworks/`，`conf.d/id.ustc.edu.cn.conf` 的 `location ^~ /tokenworks/`，cron 每 5 分钟从 `main` 同步）；那边现在只负责 301 跳转。

### 9.3 核对

```bash
curl -sI https://tokenworks.ustc.edu.cn/ | head -1                          # 200
curl -sI https://tokenworks.ustc.edu.cn/guide/ | head -1                    # 200
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://id.ustc.edu.cn/tokenworks/   # 301 https://tokenworks.ustc.edu.cn/
ssh -t tw sudo cat /root/nginx/static/tokenworks/.deployed-commit           # 应是刚部署的 main 提交（要 sudo 口令）
```
