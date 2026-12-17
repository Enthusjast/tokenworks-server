# 全量深度安全审计（2026-10-21）——TokenWorks / EduWork / claude-bootstrap / tokenworks-updates

## 范围、基线与方法

- **对象与基线**：
  - TokenWorks 发行仓 `main` `9b36b3f`（VERSION **0.2.102**，核心锁 EduWork 0.4.6 `a38a0b9`，DSH **candidate-v0.2.1-rc.2** `687f282e`）。
  - EduWork 核心 `eduwork-core-027` `a38a0b9`（相对 10-17 审计的 0.4.5→0.4.6，271 个变更文件）。
  - claude-bootstrap 服务端 `main` `6171f41`（新增错误上报、按用户限流、公告横幅、平台自动开通）。
  - **基线后增补（同日）**：claude-bootstrap `f00ddf0`（新增 `GET /doc/claude/usage`）、`d06cb82`（`/report` 的 DPoP htu）；TokenWorks `f60507c`（用量插件改经 bootstrap 查平台官方用量接口）。见 F2 节。
  - tokenworks-updates 更新源 `ce47f82`（0.2.102）。
- **对照**：`SECURITY-AUDIT-2026-10-05.md`（全项目）、`SECURITY-AUDIT-2026-10-17.md`（发行仓增量）。
- **方法**：两个并行深度审计子代理（桌面外壳新功能、Host/新增插件权限面）+ 服务端/更新源/供应链/密钥独立审查 + 离线核实 CVE 修复版本 + 工作树与三个仓库全 git 历史敏感材料扫描。
- **信任边界**：登录凭据 → 更新与签名 → 本机 HTTP/路由与 IPC → 模型网关与用量 → 浏览器/网络工具 → 服务端鉴权与限流 → CI 与密钥 → 供应链。

## 结论

**未发现高危可利用漏洞。** 新增功能（错误上报、后台静默更新、启动遮罩、banner、dsh-wechat 0.13.2 合入、DSH rc.2 内核升级）整体保持高安全基线；发现 **1 个中危（browser-upstream 有限 SSRF/私网探测）**、**1 个设计面中危（静默更新取消出口）**、**7 个低危**，以及若干观察。已可对外发布无阻塞项。

---

## A. 发现清单

| 编号 | 级别 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- | --- |
| B1 | 中 | EduWork `dsh-plugins/tool-browser/lib/core.js:5-15` + `dsh-plugins/browser-upstream/lib/permission.js` | **browser 导航私网判定是纯主机名字符串正则，不做 DNS 解析**：a) DNS rebinding（公网域名→回环/内网，无提示）；b) 重定向绕过私网确认（导航到公网 URL 不询问、到私网才询问；Playwright 跟随 302 到内网时不再判定）；c) IPv4-mapped IPv6（`[::ffff:7f00:1]`）判 PUBLIC；d) 只读工具（snapshot/network_requests 等）无条件静默放行，叠加后**公网页面可 302 到内网并被静默读回**。触发前提：AI 已在该会话、正操作已批准的公网页面并经重定向/rebinding 触达内网。官方 `web-fetch-http` 已专门处理 IPv4-mapped/NAT64，此浏览器路径没有。 | **已修**（核心 `f8c3f7e`）。导航前做一次真实 IP 解析并拒绝回环/私网（含 `::ffff:*`、`0.0.0.0`、尾点 `localhost.`、CGNAT 100.64/10、`.lan/.localdomain`）；仅跟随与批准同主机的重定向（跨主机重新确认）；只读工具绑定「当前页面仍在已批准 URL」再放行。 |
| B2 | 低 | 同上 `core.js` | `0.0.0.0`、尾点 `localhost.`、`localhost.localdomain`、`.lan/.home/.corp/.localdomain`、CGNAT 100.64.0.0/10 等私网样式漏判，均无提示。 | **已修**（核心 `f8c3f7e`）。并入 B1 的真实 IP 解析修复。 |
| B3 | 低 | `permission.js:4,24` | `browser_snapshot`/`browser_console_messages`/`browser_network_requests`/`browser_wait_for` 在无 filename 时一律放行，不校验当前页面是否仍是已批准 URL。 | **已修**（核心 `f8c3f7e`）。绑定已批准页面后再放行只读工具。 |
| B4 | 低 | `permission.js:11-13` | `browser_tabs action=new` 的 URL 不做 normalizeURL 校验（仅 browser_navigate 校验），可打开 `file://` 经一次 ask。 | **已修**（核心 `f8c3f7e`）。统一所有 URL 入参的 normalizeURL 校验。 |
| M1 | 中（设计） | EduWork `dsh-electron/src/silent-updates.mjs` + `software-update-control.mjs:45-49` | 静默更新一旦进入「下次启动自动安装」状态（ready），用户既无法取消这次安装、也无法关闭自动更新（requireIdle 拒绝），直到装上。非漏洞（保留自动更新即持续同意；关闭后无强制路径），属「同意边界偏激进、无取消出口」。 | **已修**（核心 `38a91e9`）。增加「取消已排定安装」动作；允许在 ready 状态切换自动更新。 |
| L1 | 低 | `window-state.mjs:40-41`、`product.mjs:409` | 窗口状态 `.tmp` 与 `desktop-start.json` 未设 mode（默认 0644），与本项目其余状态文件（普遍 0o600）不一致；内容非敏感。 | **已修**（核心 `0272634`）。两处均以 0600 写临时文件后原子替换。 |
| L2 | 低 | TokenWorks `edition/plugins/tokenworks-bootstrap/lib/error-report.js` | 错误上报默认开启并**未登录时匿名发送**（服务端未带令牌也照样记录为 `auth=none`）。字段白名单严格（类型/原因码/次数/版本/系统/arch/randomUUID install_id），无路径/用户名/对话/日志原文，服务端不记 IP、只换 sub_hash，前端文案明确告知。风险主要是「匿名端点了哪些人有此能力」——任何人可 POST `/doc/claude/report` 制造记录或探测，服务端有 120/min + 每 install 6/min 限流与 400 拒收。 | 保持限流与 400 拒收；如需进一步收敛可对匿名上报降频或要求 fuzz-resistant schema。当前为接受态；2026-10-22 负责人确认维持现状（登录前的启动、网络与配置错误最需要收集）。 |
| L3 | 低 | EduWork `dsh-plugins/workbench-native/lib/data-import.js:227-238` | 旧客户端会话 `header.cwd` 为「绝对路径且存在但在程序根之外」时不重映射，直接注册为该会话工作区（仅 mkdir 不读写）。属本地旧数据可把工作区指向任意目录，影响有限。 | **已修**（核心 `0272634`）。未照搬「限制在程序根内」：同机迁移时程序根外的项目目录是用户自己的项目，应保留原位置；改为拒绝磁盘根目录和新旧 DSH 数据目录，这两类改为新的空工作区并给出提示。 |
| L4 | 低 | EduWork `dsh-host/test/native-021.test.mjs` | 未断言 loopback/端口绑定（该属性现在完全依赖上游默认 `--host 127.0.0.1 --port 0`；上游曾有 commit 改回固定 `--port 19387`）。 | **已修**（核心 `0272634`）。native-021 锁定已审阅的 Host 入口哈希，并断言入口参数只有 `--host 127.0.0.1 --port 0`。 |
| L5 | 低 | 供应链 `@modelcontextprotocol/client@2.2.0`（npm-runtime 锁） | **CVE-2026-111769**：修复版 2.3.0，当前锁 2.2.0 受影响。HTTP 传输（StreamableHTTP/SSE/OAuth）跨源重定向会重发 X-API-Key、mcp-session-id，307/308 下重发 refresh_token/client_secret。DSH 作为 MCP 客户端，**默认 stdio**（无此面）；仅当用户显式配置 HTTP(S) 远程 MCP server 且 server 跨源重定向才可达。CVSS 6.5。 | **已修**（核心 `90a930c`）。锁升级到 `@modelcontextprotocol/client@>=2.3.0`，或随上游 DSH 升版吸收（属内核锁定依赖，改锁需按 AGENTS 流程重生成并验审计记录）。 |

## B. 供应链审计

- `source-probe`（插件依赖）：**npm audit 0 漏洞**。
- `desktop-probe`（Electron 44.5.1）：**0 漏洞**。
- `npm-runtime`（运行时）：**29 个告警（19 high / 10 moderate / 0 critical）**。逐项甄别：
  - 绝大多数（vite 8.3.1、vitest、postcss、css-loader、icss-utils、remotion、source-map-js 等）位于**构建/测试/渲染打包链**，不进入桌面 Electron 运行路径；`@deepseek-ai/*` 各 high 条目 `via=[]` 为**聚合节点**（无独立 CVE，由子依赖拉高）。
  - **运行时可达的实质项**：
    - `@modelcontextprotocol/client@2.2.0`（CVE-2026-111769，见 L5）——唯一需要动作的中危。
    - `http-cache-semantics@4.2.0`（CVE-2026-93748）：`<= 4.2.0` 全受影响且**暂无修复版**；仅影响「跨用户共享缓存 max-stale」场景，桌面单用户环境不可利用（与 10-05 D4 判定一致）。
    - `vite` 的 launch-editor 系列（GHSA-698v/587h/r825）：属 **vite dev server** 的编辑器启动漏洞，构建产物不受影响。
  - 供应链机制：DSH 内核三层锁（LOCK.json 提交级 + `packageLockSHA256` + `dshIntegrity`），`prepare-dsh-runtime.mjs` 以 `npm ci --omit=dev --ignore-scripts` 装配；`pinned-browser.mjs` 对固定上游源码做输入 SHA-256 锚点断言；`vendorPackages`（mermaid）精确版本 + sha512 + 文件白名单。

## C. TokenWorks 发行仓（自 10-17 增量）

- 新增 `error-report.js`（见 L2）：采集白名单正则、`mergeEvents` 计数、`MAX_PENDING=100 / DAILY_LIMIT=50`、状态文件 0600 原子写、发送失败/429/5xx 留待下次（不重发）、400 丢弃；`send()` 登录后走 `oidc.authorizedFetch`（带令牌，服务端只换 sub_hash），失败回退匿名。
- banner（组织公告）：`bootstrap-config.js` 白名单——linkUrl 仅 https、颜色仅 `#RGB/#RRGGBB`、text 截断 200 字、坏 banner 按无处理不崩配置。
- issue 提示（未建档/Key 停用/不在范围）走账户区通栏与 models 详情，仅 `llm-key-unusable` 可点击外链，其余纯文案。
- `provider-config.js`：网关仅 bearer 模式、拒绝 custom headers（与 10-05 一致）；新增 `RETRY_POLICY`（maxRetries=1、5s 初退避）缓解平台拥塞，不改变安全边界。
- `refresher.js`：新增 `nudge()` 只在用户可处理的 issue 下至多每分钟重取一次；403（not-admitted）不再退避重试。
- 模型插件：Typert schema 全 `.strict()`，banner 字段有 zod 校验；`setReporting` 仅 `available` 时可用。
- guide/serve、skins：与 10-17 结论一致（路径穿越防护 + 测试、白名单）。
- usage：基线时与 10-17 结论一致（Typert 无独立 HTTP 面）；同日 `f60507c` 改为经 bootstrap 查询，见 F2 节。
- CI 与脚本：`checkout-core.ps1` 按锁定 SHA 浅取并在 finally 清 job 令牌；`update-source.mjs` 双前缀清单每条逐前缀签名（与 Go `validateArtifactURL` 同前缀要求匹配）；令牌均走 stdin/0600 header，不上命令行。

## D. EduWork 核心 0.4.6 新功能

- **后台静默更新**（silent-updates/software-update-control）：校验链「签名清单→在线 sidecar 哈希交叉→逐文件 SHA-256→事务备份→健康握手→回滚保留原备份」完整；提权最小化（asInvoker，测试拒绝 requireAdministrator）；下载限定私有目录 0o700 + basename sanitize；ZIP 拒绝 `../`/绝对路径/盘符/非普通文件/未声明文件。见 M1（取消出口缺失）。
- **macOS 候选包为 ad-hoc 且未公证**（`assemble-macos.mjs`）：属发布前候选流程，**正式发布必须 Developer ID 签名 + 公证 + Sparkle EdDSA 校验**，与既有发版流程一致（dev 包内测）。
- **浏览器切换**（[#173](https://github.com/ECNU/EduWork/pull/173)）：网页操作改为官方 Playwright MCP + 本仓权限层，默认随包启用并保留用户启停选择。新增私网判定不足见 B1–B4；危险 `browser_run_code_unsafe` 的 guard 硬边界（`tools.guard` 单调、不可被后注册监听器改写）与无 shell 子进程（spawn 参数数组、Session 隔离、无 TCP 监听）实现正确。
- dsh-host 移除 loopback-ephemeral-port 适配是安全的（已核实上游 rc.2 自带 `--host 127.0.0.1 --port 0`，且拒绝 `--host 0.0.0.0`）。
- 本地接口：desktop-boundary 43 位随机令牌 + 强制 loopback；native-vault 仅回环、只收 POST 且**拒绝一切带 Origin 头请求**（强反 CSRF）、32 字节 Bearer + timingSafeEqual、512KB body 上限、端点白名单；/api 双重防线（Host/Origin 围栏 + 签名 cookie）；IPC 全部 `assertDesktopSender` + 主帧校验 + 白名单。
- Go 更新器：patch 条目大小上限（<80% 全量）、sha256 格式、文件名基名化（拒穿越）、**patch URL 须与 manifest 同前缀同通道**、解压逐文件哈希比对 + 未声明文件检测、回滚事务保留原备份。
- **Mac/Windows 更新信任边界**：审计信任链应覆盖外置 `EduWork-Updater.exe`（壳层只做 spawn，下载/校验/安装全在二进制内，已核查签名→哈希交叉→逐文件 SHA-256 完整）。

## E. dsh-wechat 0.13.2 合入（H1 复核）

- H1 修复（`eacccc3`）对 /wechat/* 路由的 `connection.requestRejection`（Host/Origin 围栏 + 登录 cookie）+ JSON POST + 入站仅收扫码账号（`ilink_user_id`）在 0.12→0.13.2 合入后**完好保留**，未被上游合入覆盖。
- 新增 `utils/secure-fs.ts`（0600 原子写、路径控制）、`utils/audit.ts`、`utils/redact.ts`（脱敏）、bridge/at-refs，网络面仍是微信侧协议（getUpdates 轮询），无新增本地回调监听。

## F. claude-bootstrap 服务端（0.4.6 对位）

- 新增 `POST /doc/claude/report`：字段白名单（多字段/中文/反斜杠整批拒绝）、32KB 上限、IP 限流 120/min + per-install 6/min、令牌只换 `sub_hash`（与审计同盐）、不记 IP、按天轮转保留 90 天。实现质量高（见 L2 客户端对位）。
- 按用户限流（`RATE_LIMIT_PER_USER_PER_MINUTE` 默认 10）：验过令牌后按 `sub_hash` 计数，在查授权、调 LLM 平台之前生效，挡住单个账户的异常循环。
- 按 IP 限流：仅在 `TRUST_FORWARDED_FOR` 显式开启时采信 XFF 首跳，否则按 peer IP，防伪造绕过（M-03 遗留项已落代码）。
- JWT 只 RS256、JWKS 按 kid 取钥、强制 iss/aud/exp/sub、client_id 白名单；introspect 分支必须 client_secret 认证；DPoP 支持（jti 防重放 + ath 绑定）；限流器键数上限 50000 防内存膨胀。
- 平台自动开通（provision）：幂等键 + 每用户 inflight 合并 + 未建档暂记缓存 + app 令牌 401 作废重换；`llm_app_client_secret` 仅环境变量读取不落日志。
- `.env.example` 全占位符；`.env` 已 gitignore。
- 观察（已修，`d06cb82`）：`/report` 校验 DPoP 证明时用的是 bootstrap 端点的公网地址作 htu，DPoP 绑定令牌在上报端点必然校验失败、退回匿名记录（`auth=invalid`）。不放宽任何校验，只影响 sub_hash 归属；已改为按 `/report` 自身地址校验并加测试。

## F2. 额度用量（基线后增补，claude-bootstrap `f00ddf0` + TokenWorks `f60507c`）

- **变化**：用量插件原先在本机用个人 Key 直查 LiteLLM `/key/info`、`/user/info`；现改为带 dsh-oidc 登录令牌请求 `GET /doc/claude/usage`，由 bootstrap 用平台应用令牌代查 `GET /api/open/v1/users/{staff_id}/usage`。应用令牌（client_credentials）只在服务端，本机不接触；插件也不再用个人 Key 发管理类请求。
- **鉴权与越权**：与 `/bootstrap` 同一套令牌校验（JWT/introspect、DPoP 按 `/usage` 自身 htu）；只允许 `LLM_KEY_CLIENTS` 中的客户端（其余 404）；先过授权（claim 或用户表）。`staff_id` 只取自令牌 claim 并按 `^[A-Za-z0-9]{1,64}$` 校验，`key_id` 取自服务端为该人下发的 Key（再按平台格式校验），**客户端没有任何可控的查询参数**，不存在按工号或 Key 越权查询他人用量的路径。
- **数据最小化**：响应按白名单转发（顶层状态与时间、该 Key 的窗口/限额/状态、它引用的那一个额度账户），去掉 `staff_id`、Key ID、项目、账户 `ref` 与平台用户 ID；平台本身不返回密钥。`cache-control: no-store`。
- **滥用与可用性**：按 IP 120/min、按人 6/min；同人同 Key 结果缓存 20 秒，平台 429 映射为 503 `llm_usage_busy`；缓存键数超 10000 时清过期项。成功查询不记审计（弹窗打开期间每 30 秒一次），失败记 `event=usage`（只含 sub_hash、状态码与平台错误码）。
- **客户端**：`usageUrl` 必须 HTTPS（与 `reportUrl` 同规则）；令牌由 dsh-oidc 持有，`fetchUsage()` 调用方拿不到令牌；响应 256KB 上限、15 秒超时；快照状态异常时金额保持 null，不补零。wire schema 仍为 `.strict()`。
- 结论：未引入新的高/中危面；相对旧方案，减少了本机持 Key 访问网关管理端点的面。

## G. 密钥与敏感材料

- TokenWorks / EduWork / tokenworks-updates / claude-bootstrap：工作树 + **全部 git 历史**未发现私钥、令牌、client_secret、口令文件（仅钥匙串/环境条目名引用）。EduWork 新增 GitHub Actions workflows 无语义 secrets 引用。
- 私钥（内容签名、更新签名、证书、notary）只存在于负责人钥匙串/文件，脚本经 stdio/钥匙串读取，符合 AGENTS 安全规则。

## H. 上游版本与待办衔接

- 内核 DSH 0.2.1-rc.2 `687f282e`（Node 24.18.0、pnpm 11.28.5、Electron 44.5.1、mailparser 3.9.35、fast-uri 已跟上）——10-05/10-17 的 P1/D1/D2/D3/D4 要求在新内核中均落实。
- **10-17 的两个低危均已修复（本次核实）**：
  - N1 dxf `move_layer`：改为固定查询 `msp.query("TEXT MTEXT")` + API 层 `e.dxf.layer == from` 比较，不再 f-string 拼接 layer 名 ✓
  - N2 guide iframe：已加 `sandbox="allow-popups allow-popups-to-escape-sandbox"`（`src/client.ts:66`）✓

## 处理建议（按优先级）

1. **本周期内修**：~~B1+B2+B3+B4~~ 已修（核心 `f8c3f7e`，见记录）；~~L5~~ 已修（核心 `90a930c`，见记录）。
2. **本周期内评估**：~~M1~~ 已修（核心 `38a91e9`，见记录）；~~L1~~、~~L4~~ 已修（核心 `0272634`）。
3. **随版本修复**：L2（错误上报，2026-10-22 确认维持）；~~L3~~ 已修（核心 `0272634`）。
4. **已核实**：10-17 的 N1/N2 均已修复（见 H 节）；browser 能力随 0.2.102 在 dev 包验收。

## 记录（2026-10-21）

- 审查基线：TokenWorks 0.2.102 / EduWork 0.4.6 `a38a0b9` / claude-bootstrap `6171f41` / updates `ce47f82`。
- 同日增补：F2 额度用量（claude-bootstrap `f00ddf0`、`d06cb82`，TokenWorks `f60507c`）；F 节按用户限流描述更正；B1(b) 措辞更正。
- B1–B4 修复（核心 `f8c3f7e`，TokenWorks 锁定 `bb8ac7d`）：私网判定改为解析 IP 字面量（含 IPv4 映射、NAT64 `64:ff9b::/96`、6to4、`0.0.0.0/8`、CGNAT、RFC 6890 特殊段、2000::/3 以外的 IPv6）和本机/局域网名称（尾点、单标签、`.localhost/.lan/.home/.corp/.localdomain/.home.arpa/.intranet`）；`browser_navigate` 与 `browser_tabs new` 统一做 URL 校验（B4）并先 DNS 解析，任一答案为私网、解析失败或 3 秒超时都改为询问（B1a/B2）；post-execute 读取 Playwright 结果中的 `Page URL` 与标签页行，页面停在未经确认的私网来源（重定向、rebinding、点击跳转）时拦下整条结果（B1b），之后只读工具改为询问，直到页面回到公网（B3）；用户确认过的私网来源在本会话内放行。未采用审计建议中的「跨主机重定向一律重新确认」：公网之间的跳转属正常浏览，风险只在落到私网。同时把 dsh-wechat 0.13.2 带入的开发者绝对路径（含一位用户的 Windows 用户名）换成合成路径，核心通用审计恢复 `errors: []`。残余：Chromium 自行解析域名，在我们解析与浏览器解析之间翻转的 rebinding 要等下一次结果报告页面时才拦下；不带页面行的 console/network 读取依赖最近一次报告的页面。官方 MCP 启动参数固定，无法在浏览器层加私网拦截，彻底消除需上游支持（可报上游）。
- L5 修复（核心 `90a930c`，TokenWorks 锁定 `4a507f8`）：npm-runtime 用 `overrides` 把 `@modelcontextprotocol/client` 与 `core` 固定为 2.3.1（2026-10-05 发布，满足两周规则）；锁文件只替换这两个条目，`LOCK.json` 锁哈希同步更新，运行时锁测试与 `npm ci --dry-run` 通过。2.3.0 起 HTTP/SSE 传输新增 `redirectPolicy`，默认只跟随同源重定向；`dsh-mcp-client` 使用的导出不变。两包许可证由 MIT 改为 Apache-2.0。升级内核时按核心 `docs/backports/MCP-CLIENT-OVERRIDE.md` 复查，上游已升到 ≥2.3.0 即删除 override。待 dev 包验收：配置一个 HTTP 远程 MCP 服务器能正常连接、列工具与调用。
- M1 修复（核心 `38a91e9`）：Windows 更新程序新增 `cancel-scheduled-update`，清除下次启动安装并在 `pending-update.json` 记录 `installDeclined`，安装包保留；后台静默更新不再重新排定或提示已取消的版本，更新的版本照常处理。更新提示在已排定时提供「不安装此版本」，已取消时提供「下次启动时安装」。安装包已就绪时允许关闭软件更新：Windows 先取消排定；macOS 由 Sparkle 排定的退出时安装没有公开接口可撤销（Sparkle 2.10 `SPUUpdater` 无此 API），这一版本仍会在退出时安装，关闭后的状态写明版本。检查、下载、安装进行中仍不能切换开关，切换渠道仍要求空闲。待 dev 包验收：Windows 静默排定后点「不安装此版本」，重启不安装、6 小时内不再排定；再选「下次启动时安装」后重启安装。
- Node 安全更新（基线后增补）：Node.js 2026-10-21 安全公告影响随包 Node（Brotli 解码越界写可经 `web_fetch` 触达、TLS 主机名校验、`dns.resolve` 截断）。核心移植上游 ECNU/EduWork#195（`5318f72`），随包 Host/媒体运行时、构建工具链与 CI 升到 24.22.1，构建入口校验运行中的 Node 与清单一致，旧 Node 准备的 Host 回执被拒。上游 0.4.7 的其余改动（装配重构 #183/#193、通知协议、日历）未随此合入。词元工坊 `.nvmrc`、Windows Runner 安装脚本与文档同步到 24.22.1；Mac 构建机与两台 Runner 需安装 Node 24.22.1 后才能出包。
- CVE 编号（L5、`http-cache-semantics`）取自离线 npm audit 输出，未联网复核编号；处理以 audit 给出的受影响/修复版本为准。
- 本报告与 `SECURITY-AUDIT-2026-10-05.md`、`SECURITY-AUDIT-2026-10-17.md` 构成审计主档。
