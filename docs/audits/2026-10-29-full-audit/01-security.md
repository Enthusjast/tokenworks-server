# 词元工坊 dsh-desktop 专项安全与凭据审计（2026-10-29 只读）

## 审查基线（三个仓库最新 HEAD）

| 仓库 | 分支 | 实际审查到的 HEAD（`git log --oneline -1`） | 相对上次审计（2026-10-24）落点 |
| --- | --- | --- | --- |
| tokenworks | `main` | `e76d85ba core lock: notification settings no longer flash` | 自 `fb1f8fc`（0.2.104 候选）以来新提交 |
| EduWork | `eduwork-core-027` | `a773ae0a plugins: titles and descriptions for the bundled core plugins` | 自 `17417012`（0.4.7）以来新提交 |
| tokenworks-updates | `main` | `e4f773a TokenWorks 0.2.105` | 自 `ec4a750`（0.2.103 发布）以来新提交 |

已通读 `tokenworks/AGENTS.md`（§1 仓库、§4 发版、§6 安全规则、§7 已知情况），并先浏览旧审计主档
`docs/audits/SECURITY-AUDIT-2026-10-05/-17/-21/-24.md` 与 `PLUGIN-REVIEW-BRIEF.md`，避免重复报告已确认的旧结论。
本报告重点是：【0.2.105 以来的新改动与新风险】+【旧审计未覆盖的盲区】。

范围关键词：tokenworks 的 `edition/plugins/tokenworks-bootstrap`（`lib/error-report.js`、`lib/gateway-route.js`、`lib/refresher.js`、`lib/index.js`、`lib/bootstrap-config.js`）、`deploy/sync-updates.sh`、`content/` 签名配置、`tools/update-source.mjs`、`ci/*`、`.gitlab-ci.yml`；tokenworks-updates 全部 `.sig`/清单/内容包/同步脚本/nginx 跳转表；EduWork 的 `dsh-desktop/internal/updater`（Go）、`dsh-electron/src`、`scripts/*` 补丁、`packages/dsh-mail`、`dsh-host/publisher-bootstrap.mjs`、`dsh-host/content-update-protocol.mjs`。

> 本仓库工作树按 `core.autocrlf=true` 检出的 JSON 为 CRLF，而 git blob 为 LF。所有签名验签均为对 **git blob 的字节精确还原（LF）** 后用已发布公钥完成，规避了行尾干扰（见「已实测核对」）。

---

## 结论

**未发现高危、未发现可被证实利用的中危。** 0.2.105 的改动整体保持此前审计的高安全基线；更新/签名配置信任链经**实测验签**完好（含新增的 `/v2` 配置源与双前缀清单）；新增的邮件助手启用、错误上报指纹化、断点续传等均为有补偿控制的功能扩展。
发现 **5 项建议级**与若干观察/跟进项（含 1 项运行态需负责人到服务器核对的待确认项），均无发版阻塞。

---

## A. 发现清单

### [建议] T1：tokenworks-updates 仓库无 `.gitattributes`，Windows 检出/二次提交会把清单与签名转成 CRLF，存在断掉验签链的运营隐患
- 仓库与路径：tokenworks-updates（无 `.gitattributes`；`git check-attr` 空）→ 影响 `deploy/sync-updates.sh`:55 校验的 `static/**/latest-*.json.sig` 与 `static/**/latest-*.json`
- 描述与证据：本机 `core.autocrlf=true`，工作树清单字节为 `7B-0D-0A…`（CRLF），而 git 内 blob 为 `7B-0A…`（LF，已用 `git cat-file blob` 还原并 `git hash-object` 核对）。签名是对 LF 字节做的（`tools/update-source.mjs` 用 `JSON.stringify + '\n'` 写盘并取同一文本验签），服务端（Linux nginx 克隆，autocrlf=false）正常。风险仅存在于**未来在 Windows 上直接生成/提交更新源**的场景：若有人用 GUI/编辑器把 CRLF 内容提交进去（当前 git 会在 add 时 clean 为 LF，天然安全），或某个脚本直接把工作树 CRLF 文件当作“已签名内容”重新打包，客户端（`dsh-desktop/internal/updater/signature.go` 对原始字节验签）将验签失败 → 全员更新不可用。
- 影响：**可用性/供应链稳定性**，非密钥泄露；一旦发生会表现为“更新清单签名无效已拒绝”，且难以快速定位。
- 修复建议：给 tokenworks-updates 增加 `.gitattributes`：`*.json -text`（或 `*.json text eol=lf`）、`*.sig -text`、`*.xml -text`；在 `deploy/sync-updates.sh` 里对 `.sig` 追加“无 `0D` 字节”的核对（`! LC_ALL=C grep -q $'\r' "$f"`）作为早发现护栏。

### [建议] T2：真实 OIDC clientId 以明文存在于 tokenworks-updates 仓库的签名配置包内（合规，但需管理口径）
- 仓库与路径：tokenworks-updates `content/v2/bundles/content-4-3403b7e3…json`（`oidc.clientId`）及 `content/v2/{stable,development}/latest.json` 的 base64url `payload`
- 描述与证据：内容包内配置 `"clientId":"tokenworks"` 为真实值；tokenworks 源码侧 `content/configuration.json` 仍为占位符 `replace-with-tokenworks-client-id`，`ci/validate-publisher-product.ps1` 也强制“随包配置不应包含客户端 ID”。两者符合 AGENTS §6“真实 clientId 只经签名配置下发”。
- 影响：该 clientId 是 OIDC **public client 标识（非机密，配合 PKCE）**，泄露 ID 本身无授权危害；真正风险在于「tokenworks-updates 是公开访问的更新源，其仓库不应被误以为私有而公开」。若仓库公开，攻击者可解析出 clientId 与完整的登录参数（signature 仍验得了），可对登录流程做 DoS（冒充 client 发送授权请求耗尽 Provider 限流等）。
- 修复建议：保持该仓库私有；若确需公开源码仓库，将内容包改由 CI/服务器侧注入 clientId（仓库内只放占位符 + 签名公钥）。

### [建议] T3：邮件助手随 0.2.105 默认启用，需作为新的默认攻击面持续关注（含依赖修复的核实）
- 仓库与路径：tokenworks `edition/distribution.json`（`dsh-mail-assistant` 由 `disabled:true` 改为 `config` 含 USTC 服务器、随包启用）；配套新增 `edition/plugins/tokenworks-mail-guard/`、`tokenworks-mail-defaults/`
- 描述与证据：默认配置 `readEnabled/sendEnabled=false`，只预置 `mail.ustc.edu.cn` 993/465（implicit TLS），邮箱由 ID Token 的 email claim 预填（校验 `^[a-z0-9._%+-]{1,64}@(?:mail\.)?ustc\.edu\.cn$`，不落盘不写日志，`mail-defaults/lib/index.js:15-24`）。**依赖修复已核实**：随包 `@eduwork/dsh-mail` 升到 0.2.3（`third_party/dsh/candidate-v0.2.1-rc.3/source-probe/package-lock.json` 锁 0.2.3，`packages/dsh-mail/package-lock.json` 锁 `mailparser 3.12.4`、`nodemailer 10.2.1`，均高于 10-24 审计 R8 要求），10-24 的 R8 邮件依赖高危链已闭环。安全兜底：`tokenworks-mail-guard` 对每一次 `mail_send` 强制 `ask` 并展示正文前 2000 字（`lib/index.js:16-50`），先于插件自身判断、与权限模式无关；邮件口令以 volatile credential ref（`PASSWORD_REF_NAME`）经 `EncryptedVault`（DPAPI/Keychain/libsecret）存取，不落明文配置。
- 影响：默认开启使收信/发信组件（历史上出过 H1 微信接口、R8 依赖漏洞的同源子系统）进入所有新安装，若用户自行打开 IMAP 读信，不可信外部邮件将作为数据进入智能体上下文。当前默认暴露面≈0（读写均需用户显式开启），但**受面人数从“零”变为“全体新用户”**。
- 修复建议：维持 read/send 默认关闭；发版说明明示“邮件助手未启用读信/发信”；监控上游 dsh-mail 安全公告；在 runbook 加入“邮件口令只存系统凭据库”的验收点；对 mail-guard 的第三方绕过（如其他工具名绕过 `SEND_TOOL`）在下次审计复核。

### [建议] T4：错误上报新增事件字段与 reason 格式需要服务端同步，否则新遥测会被 400 拒收
- 仓库与路径：tokenworks `edition/plugins/tokenworks-bootstrap/lib/error-report.js`（`errorCode`/`crashDetail`/`logEvents` 新增 `dns/proxy/shutdown/timeout/memory-high/memory-low/gpu` 等 reason，`other-<6位指纹>`，以及 `crash/host/exit`、`crash/oom/0x…` 等带 `/` 与十六进制退出码的 reason）
- 描述与证据：10-21 审计记录 ai-bootstrap 的 `/report` 有严格字段白名单（多字段/中文/反斜杠整批拒绝、32KB 上限、每 install 6/min 限流）。本次客户端新增的 reason 形态（如 `crash/oom/0xC0000017`、`memory-low`、`other-ab12cd`）是否在服务端 schema 白名单内无法在本仓库核实（ai-bootstrap 未检出）。
- 影响：若服务端未同步，新增事件会被 400 丢弃（只影响遥测覆盖率，不改变安全边界）；若服务端白名单是按“枚举”校验，某些含 `/` 的 reason 可能被整批拒收，同时拖累其后同类事件。
- 修复建议：下个迭代把两端的 reason 枚举对齐（或服务端改为“首段枚举+尾段正则”的宽松校验）；在未能核实前，预留一次「同一批内出现 400 后逐条降级发送」的兜底（当前实现是一批 400 全部丢弃）。

### [建议] T5：Linux 更新端 zsync 一致性比较改为“忽略双前缀”，需知悉语义放宽
- 仓库与路径：EduWork `dsh-electron/src/linux-appimage-updates.mjs`（`updatePath()`，commit `efdf070a`）与 tokenworks `tools/update-source.mjs`（Linux 双前缀清单，本轮新增）
- 描述与证据：`updatePath` 只比对 `UPDATE_PREFIXES` 之后的路径；`tools/update-source.mjs` 现按 `windowsBases` 两套前缀各写一份 `latest-linux-x64.json(.sig)`，AppImage 地址保持旧前缀以与 zsync 头一致。断言仍保留：清单 Ed25519 验签（`verifyLinuxManifest`）、`manifest.distribution/channel` 校验、`manifestURL/zsyncURL` 前缀白名单（`assemble-linux.ps1` 强制 `https://id.ustc.edu.cn/(doc/claude/tokenworks-updates|tokenworks/updates)/stable/…`）。
- 影响：放宽的是“清单内 zsyncUrl 与安装包内 zsync 地址必须逐字相同”这一一致性断言，两前缀指向同一 nginx 更新源，且清单本身必须持有签名私钥才能伪造——无实际安全影响，仅作语义记录，防止后续审计误判为回归。
- 修复建议：不需要改动；在 DEPLOY-RUNBOOK §7.5 注明“双前缀为同一源，签名私钥唯一”。

---

## B. 已实测核对的信任链（做得好的部分）

以下为本次**动态验签/字节级核对**结果，均通过：

1. **Windows/Linux 更新清单签名**：以随包公钥（`edition/desktop/windows-updates.json`、`linux-updates.json` 的 `RQvX20G…`，与 `mac-updates.json` 的 `publicEDKey` 一致）验签 `e4f773a` 提交下的 6 份 `latest-*.json(.sig)`（stable/development × 旧/新前缀）——**全部通过**，签名长度 64 字节、Ed25519。Go 更新器 `signature.go:verifyManifest` 强制验签（缺失/无效即拒），与 `download.go` 的 HTTPS+同前缀白名单（`updater.go:278-286`）+ `.sha256` sidecar 交叉 + `sha256` 逐文件校验的完整链路不变。
2. **内容签名配置**：以随包内容公钥（`edition/publisher/publisher-bootstrap.json` 的 PEM `QaBXG…`）验签 4 份内容 feed（`content/{,v2}/…/latest.json` 的 base64url payload）——**全部通过**；`content-update-protocol.mjs` 的 `verifiedManifest`/`trustedBundleURL`/`authenticatedBundle`（Ed25519 验签、revision 防回退、公钥必须 Ed25519、bundle URL 只能在源内、反原型污染、路径/类型白名单）完好。`tools/sign-content.sh` 从 `content/configuration.json` 的占位符替换真实 clientId，签名私钥只在负责人 Mac。
3. **`deploy/sync-updates.sh`**（tokenworks 与 tokenworks-updates 两份逐字节一致）：`flock` 串行、nginx 跳转表先验证（`validate-update-map.py`：只允许 `map $uri` 结构 + `https://pan.ustc.edu.cn/seafile/seafhttp/f/<hex>/` 跳转行、不允许删除/改指已发布路径）、JSON/XML 语法、`.sig` 格式正则（`[A-Za-z0-9+/]{86}==`）与“必须有对应清单”、内容包名称=SHA-256 校验、渠道与目录一致性、先内容包后清单的替换顺序——全部合规。
4. **bootstrap/模型列表/外来数据校验**：`bootstrap-config.js` 维持 `SUPPORTED_KEYS` 白名单 + 网关 URL 强制 HTTPS/禁凭据/禁 fragment + 自定义头禁覆盖保留头 + 模型/横幅/能力字段类型与枚举校验；`provider-config.js` 仅 bear；`gateway-route.js`/`refresher.js` 未变，`notReadyGuard` 与 403 停止重试逻辑保持。新端点 `/ai/api/v1/*`、`campusCheckUrl`、report/usage/quota-reset URL 均为 `z.string()` 并逐个验证 `^https://`（`index.js:41-55`）。
5. **错误上报新代码不外泄原文**：只读崩溃日志开头 2KB（`readHead`），`crashDetail` 只取退出码/固定词；`fingerprint` 去路径/数字/非 ASCII 后取 SHA-256 前 6 位；状态文件 0600 原子写（`save()`），`MAX_BATCH=20/MAX_PENDING=100/DAILY_LIMIT=50`，失败留存/400 丢弃。
6. **CI 与密钥**：三仓库工作树 + 本次新提交范围高熵凭据扫描零命中（私钥/Runner 令牌/OIDC secret/API Key/口令）；github workflows 只引用内建 `github.token`，无仓库 secrets；签名脚本令牌经 stdin/0600 header/钥匙串，无 `set -x`；`checkout-core.ps1` 在 `finally` 清掉 job 令牌 URL；`codesign.ps1` 用证书指纹 + YubiKey PIN（不过 CI/进程）。随包更新公钥为**公钥**（32 字节 base64），未随包私钥。
7. **UA 产品标识**：`productHeaders`/`desktop-brand.userAgentProduct`/`patch-user-agent-runtime.mjs` 三层均用 `^[A-Za-z][A-Za-z0-9.-]{0,31}/[0-9A-Za-z.+-]{1,40}$` 白名单，无 CRLF/头注入；私有补丁带 `beforeSHA256` 锚点。
8. **并发续传/回滚稳健性**（Go `transferWithResume`、`retryRollbackStep`）：Range 续传有 Content-Range 校验、断点校验 SHA-256、超限回落；回滚只在分享冲突时重试 ≤15s，不向任何方向放宽签名/哈希强制。
9. **配置源 v1→v2 迁移**（`migrateFrom`）：`readPublisherBootstrap` 限制 `migrateFrom` 为 ≤16 个无凭据 HTTPS 地址、禁止等于当前源、带同公钥约束（`previousSource` 与原版本校验）；签名工具明确弹出 `migrateFrom` 字段（不进签名包）；旧配置只在本机已验证的历史签名包上物化。未发现降级/重放路径。

---

## C. 修复建议汇总（按优先级）

1. **让负责人做的事（运行态，非代码）**：核对 ai-bootstrap（新 `/ai/api/v1/*`）的 nginx XFF 覆写与 `TRUST_FORWARDED_FOR`、`/report` schema 白名单是否含本报告 T4 的新 reason 形态（T4 依赖）。
2. **低成本加固（随任一常规改动带上）**：tokenworks-updates 加 `.gitattributes` 锁定 LF（T1）；错误上报服务端 reason 枚举同步（T4）。
3. **保持关注**：邮件默认启用后的上游公告与 read 打开率（T3）；更新源仓库保密口径（T2）。
4. **维持**：进退两处审计主档的既有处理项（L2 匿名上报、O1/O2、K1/K2/A3、R4/R7 等）不变。

---

## 新增发现统计

- 高危 **0**
- 中危 **0**
- 建议 **5**（T1–T5）
- 观察/跟进（并入建议档或在文中记录）：`updatePath` 双前缀语义（T5）、clientId 仓库口径（T2）、邮件启用面（T3）、错误上报服务端同步（T4）。

## 未能验证清单（需网络/运行/服务器凭据才能确认）

1. ai-bootstrap 服务端（本工作区未检出）：`/ai/api/v1/bootstrap|report|usage|quota-reset` 的 nginx 反代（XFF 覆写、`TRUST_FORWARDED_FOR`）、按用户/IP 限流、`/report` 字段白名单是否与本报告新增 reason 形态同步。
2. 服务器 nginx 实际服务的 `content/v1`（revision 3）与 `content/v2`（revision 4）：双源在迁移窗口内的存在性与修订号是否符合防回退（本地只能核仓库 blob）。
3. 实际安装包内注入的 `windows/mac/linux-updates.json` 与仓库 `edition/desktop/*` 的一致性（构建产物不在本机；`ci/validate-publisher-product.ps1` 已覆盖 baseURL/公钥/migrateFrom，未覆盖更新公钥）。
4. `id.ustc.edu.cn/doc/claude/netcheck` 校园网检测的 geo/来源 IP 判定的运行态行为（S1/S3 已部署，非代码可见）。
5. Mac Sparkle appcast 的 EdDSA 预置签名在真实 Sparkle 2.10 中的解析与私钥匹配（只静态核了 `publicEDKey`，实机更新依赖 Sparkle 库行为）。
6. 邮件插件（如用户打开 IMAP 读信）在真实 `mail.ustc.edu.cn` 上的 TLS/认证行为与口令 vault 的端到端落库（需真实账号）。
7. 更新私钥/内容签名私钥（负责人钥匙串，不应也不可验证）。

---

## 检查方式与约束声明

- 全程只读：仅执行 `git log/diff/show/cat-file/rev-parse/archive/hash-object/check-attr/grep`、文件读取、以及用随包公钥对仓库内既有 `.sig`/内容 feed 做验签的临时脚本（脚本与中间文件均在系统临时目录，未写入任何仓库）。
- 未执行 `git push/commit/checkout`、未修改任何仓库文件内容、未解构任何密钥、未将密钥内容写入报告。
- 若报告中的 API/签名结论与未来当局验证矛盾，以负责人实际构建产物与服务端运行为准。
