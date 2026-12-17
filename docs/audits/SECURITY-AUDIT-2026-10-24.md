# 全量深度安全审计（2026-10-24）——自 2026-10-21 基线以来的新代码

## 范围、基线与方法

- **基线**（上次审计 `SECURITY-AUDIT-2026-10-21.md` 的落点）：TokenWorks `9b36b3f`（0.2.102）、EduWork `a38a0b9`（0.4.6）、claude-bootstrap `6171f41`、updates `ce47f82`。
- **本次基线**：
  - TokenWorks `main` `fb1f8fc`，即 **0.2.104 候选**（尚未推送、未发布；`VERSION` 文件未改号，仍写 0.2.103）。核心锁 EduWork 0.4.7 `17417012`，DSH **candidate-v0.2.1-rc.3** `1f81c047`。
  - 对照：已发布的 **0.2.103** 是标签 `v0.2.103`（`92b0ee2`），锁 EduWork `eb2d6433`、DSH **rc.2**。下文凡说 rc.3、0.4.7、Agent 预设、依赖安全覆盖，都只在 0.2.104 候选里，用户手上的 0.2.103 没有。
  - EduWork `eduwork-core-027` `17417012`（0.4.6→0.4.7，532 个变更文件；含上游 0.4.7 合并 + DSH rc.3 迁移 + 大量新插件）。
  - claude-bootstrap `main` `f81658b`（新增额度重置 `/quota-reset`、用量 `/usage`、DPoP `/report` 修复、apk 镜像、工具）。
  - tokenworks-updates `ec4a750`（**0.2.103 正式发布**）。
- **方法**：两个并行深度审计子代理（新网络/文件安全面、四个新插件/功能块）+ 独立复核（含 WHATWG URL 规范化的实证测试、gate 链模拟）+ 修复状态逐项核验 + 供应链 npm audit（rc.3 三块锁）+ 工作树与新增 git 历史敏感材料扫描。
- **重点**：①「上次审计的发现是否已修复」（用户最关心）；② 0.4.7 新增的远程访问/日历/批注/通知/预设/安装守卫等大面；③ DSH rc.3 内核迁移的供应链。

## 结论

**未发现高危可利用漏洞。** 10-21 审计的所有实质发现**已全部闭环修复**（见 A 节逐项核验）；本月新增的四个功能块与 Windows 安装/覆盖链路整体安全姿势扎实；子代理报告的 1 个「中危」（remote-access `/plugins/` 双重编码）经**实证测试后判定不成立**（gate 与 bundle 使用同一 WHATWG 规范化，双编码两端都不折叠，无错位可乘），降级为观察。发现极少量低危与观察项，无发版阻塞项。**注意**：本次审的是未发布的 0.2.104 候选（`fb1f8fc`），不是已发布的 0.2.103，见下文基线。另补记一个随包但默认停用的邮件插件依赖问题（R8）。

---

## A. 上次审计（10-21）发现项的修复核验 ★

| 编号 | 10-21 判定 | 修复提交 | 本次核验 |
| --- | --- | --- | --- |
| B1–B4 | 中/低：browser 私网判定纯正则、DNS rebinding、重定向绕过、IPv4-mapped 漏判、只读工具静默放行 | `f8c3f7eb` + `b80df78` | **已完整修复，且强于建议**：`tool-browser/lib/core.js` 新增 `resolvesToPrivateTarget()`——先查字面量（含 `::ffff:`/NAT64、`0.0.0.0`、CGNAT `100.64/10`、`198.18/15`、尾点 `localhost.`、单标签主机），再 `dnsLookup(all, verbatim)` 实际解析；解析失败/超时按私网处理（宁问不错）。`permission.js` 导航前未批准源 + 私网 → ask；**结果侧 `browserResult` 解析 Playwright 报告页面，重定向/点击落到未批准私网 origin 时整体 withhold（`kind:'block'`）**，不只是确认提示而是阻断读取；approved 按 Session/origin 记录。有 coverage 测试。 |
| M1 | 中（设计）：静默更新无取消出口 | `38a91e9` | **已修复**：`software-update-control.mjs:58` 关闭自动更新/取消时先 `cancel-scheduled-update`；`silent-updates.mjs:32` 用户取消排定安装的版本不再重排；有测试覆盖。 |
| L5 | 低：`@modelcontextprotocol/client@2.2.0`（CVE-2026-111769） | `90a930cd`（rc.2）+ `f3dc2fbe`（rc.3 继承） | **已修复**：override 到 **2.3.1**，lock resolved 到 `client-2.3.1.tgz`（≥2.3.0）。 |
| L1 | 低：状态文件 0644 | `02726340` | **已修复**：`window-state.mjs:42`、`product.mjs:462,529` 均 `{ mode: 0o600 }` + 原子 rename；测试增补。 |
| L3 | 低：导入 cwd 程序根外不重映射 | `02726340` | **已修复**：`data-import.js:12` `keepsExternalWorkspace`——程序根外的保留原位置，但**磁盘根或数据目录**改为新空工作区；测试增补。 |
| L4 | 低：native-021 缺 loopback 断言 | `02726340` | **已修复**：`native-021.test.mjs:53,58` 新增「pinned Host 入口是已审阅 loopback ephemeral-port」与「Host 只监听 127.0.0.1:0」两个断言。 |
| L2 | 低（接受态）：错误上报匿名端 | `168664a` | **维持现状**（commit 记录）。服务端限流 120/min + per-install 6/min、字段白名单，接受。 |

**结论：10-21 的 B1–B4/M1/L1/L3/L4/L5 全部闭环，且已随 0.2.103 发出；L2 维持接受态。**

## B. 新发现清单（0.4.7 / rc.3 期间）

| 编号 | 级别 | 位置 | 说明 |
| --- | --- | --- | --- |
| R1 | 观察（子代理报中，实证降级） | `packages/dsh-remote-access/src/host/adapter.ts:88-96` | 子代理声称 `/plugins/` 代理可经双重编码 `%2e%2e` 绕过 gate 抓宿主 loopback /api。**实证否定**：`handler.ts` 的 gate 与 adapter 的 bundle() 都用同一个 WHATWG `new URL()` 规范化，行为完全一致——单层 `%2e` 在 gate 层即被折叠并进白名单判定（default-deny 保持）；双层 `%252e`/`..%2f` 在**两端都不折叠**，bundle 抓取的仍是 `/plugins/` 前缀路径，宿主 loopback 同样不解成 `/api`。无「一端折叠一端不折叠」的错位。**另注**：该插件不算发行装配（见 D 节），本发行不可达。仅记观察：宿主 loopback `/plugins/` 静态资源如含敏感未认证 GET 路由仍建议保持 default-deny（当前已如此）。 |
| R2 | 低（上游跟踪） | `packages/dsh-remote-access/src/relay/id-token.ts:77-85` | id_token 密钥缓存：未知 kid ≥60s 才重抓、最多缓存 1h → 被撤销的签名密钥有最长 1h 验签窗口。属常见撤销窗口，上游默认可接受。 |
| R3 | 低（上游跟踪） | `packages/dsh-remote-access/src/relay`、`id-token.ts:90` | 中继/issuer 允许 `http:` 明文（E2E 密文不可解，但控制面可被降级/MITM 且 `RELAY_CLIENT_IP_HEADER` 在未置于反代时可伪造）。靠运营配置约束；远程访问本发行未启用。 |
| R4 | 低（观察） | `dsh-plugins/calendar/`（未装配入本发行） | ICS 导入无大小上限、事件展开无上界（本地域 DoS，工具层有 MAX_WINDOW_DAYS 护栏）；`calendar_notes` 等读工具无门槛（模型可读私有笔记，信息面）。均需用户显式使用，且该插件不在本次发行装配。 |
| R5 | 观察 | `dsh-plugins/calendar`、`packages/dsh-annotation`、`dsh-plugins/notifications` | calendar/annotations/notifications 三个新面整体无高/中问题：ICS 解析无回溯/无命令执行、提醒投递经校验来源协议且标题消毒、批注零 innerHTML、通知协议多层校验（127.0.0.1+随机令牌+拒 Origin+体上限+白名单+哈希 key）。notifications 随本发行，直接适用。 |
| R6 | 观察 | 上游 ptc 预设 | `agentPresetDefaults` 允许 `default:'ptc'`（只要不同时 disabled）；TokenWorks 实际把默认设为 `tokenworks-standard`（base 于 **standard**）且 **disabled: ['ptc']**——不把新用户导向 ptc，P4 担忧对新用户消解。老用户（升级前已有数据）不套用该策略，PTC 保持开启，与 0.2.103 一致。仅留「上游 ptc/minimal/cordis 预设定义在发布 npm 中，若未来改动默认需复核其权限/浏览器姿态」。 |
| R8 | 低（默认停用；依赖本身高危） | `@eduwork/dsh-mail` 0.2.1（0.2.2 相同） | 打包进 `lib/index.js` 的 nodemailer 9.1.1／10.0.1、mailparser 3.9.23 受 GHSA-v53p-9fqp-m79j、GHSA-prgh-xp8r-p3m5（收信触发 DoS，高危）及多项地址解析问题影响，需 nodemailer ≥10.1.4。该包随 0.2.103 与 0.2.104 候选发出，但词元工坊默认停用（`dsh-mail-assistant` disabled），只影响手动启用并配置收信的用户。source-probe 里锁的 nodemailer 10.0.15、mailparser 3.9.35 不作用于随包代码。已记 BACKLOG，等 ECNU 修复后重新发布。 |
| R7 | 低/观察 | `dsh-desktop` Windows 安装 | `Global\EduWorkInstall-<sha256>` 互斥体对非提权标准账户在 Global 命名空间建立对象可能 `ACCESS_DENIED` 被包装成 ErrBusy（建议标准账户实测）；可预测名可被本地进程预创建造成该安装恒忙（本地 DoS，低）。`copyFileReplace` 为 Remove 后 Rename（非原子、瞬时缺文件），有事务+备份兜底。 |

## C. 供应链审计（DSH rc.3）

- `candidate-v0.2.1-rc.3`：DSH `1f81c047`、**Node 24.22.1**（安全升级，对 10-05 P1 线的延续）、pnpm 11.28.5、LOCK.json 提交级 + `packageLockSHA256` 双层完整性。
- **npm audit**：
  - `source-probe`：**0 漏洞**。
  - `npm-runtime`：**0 漏洞**（rc.3 加 `f3dc2fbe` 安全覆盖后的结果，只适用于 0.2.104 候选；已发布的 0.2.103 仍是 rc.2，即 29 项，其中 MCP client 已由 `90a930cd` 覆盖到 2.3.1）。
  - **未覆盖 `@eduwork/dsh-mail`**：该包随发行装配（`config/assembly.eduwork.json`），独立锁 `third_party/npm-015-rc1/dsh-mail-assistant/LOCK.json`，上面三块 audit 都不含它。见 B 节 R8。
  - `desktop-probe`（Electron 44.5.1）：**3 项告警**（high×2 + moderate×1，**均 fix=False 不可本仓独立修**）：a) `@electron/get → undici`（EventSource 内存 DoS、SRI 算法令牌大小写绕过、过度 content-encoding DoS）——属**开发期下载 Electron 二进制**用，不随桌面运行时；b) `electron` 标注 eMudhra 中间证书泄露缓解——Chromium/Web PKI 侧事件，44.5.1 已是最新锁定。**记录待跟踪**（升级 Electron 消化），非本仓可独立修复项。
- 供应链机制延续 10-21：锁文件 SHA256 校验、`npm ci --omit=dev --ignore-scripts`、`pinned-browser.mjs` 锚点断言、vendorPackages 精确版本+sha512。
- 新 `docs/backports/DEPENDENCY-ADVISORIES.md` 记录了依赖告警清单与退役/覆盖策略（含 MCP-client override、fast-uri/ip-address/zod/source-map-js 安全覆盖）——供应链管理已文档化。

## D. 发行面与影响边界（重要）

- **remote-access / calendar / annotations** 是 EduWork 上游 0.4.7 的**独立 npm 发布单元**（`packages-release.yml` 清单含 dsh-remote-access 等），**不在 `config/assembly.eduwork.json` 的 localPlugins/externalPackages 里，也不在 TokenWorks edition/distribution.json 中**——**不随 0.2.104 候选发行**（0.2.103 本就没有 0.4.7），用户无法经默认装配获得。其中的 R1/R2/R3/R4 对当前发行**不可达**，属上游跟踪项。
- **notifications** 随 0.2.104 候选（assembly 有 `dsh-plugins/notifications`），已审（N 系列，无问题）。
- **wechat 0.13.3** 合入：相对 0.13.2 无本地回调/协议面变化（CHANGELOG 无实质变更），H1 鉴权继续适用（0.13.2 已核 `requestRejection` 完好，0.13.3 未触碰）。
- **Agent 预设**（`fb1f8fc`，0.2.104 候选）：新用户默认 `tokenworks-standard`（base standard，安全默认），disabled ptc；**老用户保持原状**（默认 standard、PTC 仍开启），以免已有 PTC 会话打不开。4 个自定义预设 base 全取自 standard、仅元数据、不允许自定义权限/工具（`native-profile.mjs` 校验链）。用户配置写入（`configuration-file.mjs`、`native-profile.mjs`）为 `wx` + 0600 + rename，并拒原型污染键；新增的新老用户标记 `.eduwork-agent-presets.json` 由 `product-profile.mjs` 的 `atomicJSON` 写入，原子但**未设 0600**（按 umask，通常 0644）。内容只有 `{schemaVersion, legacy}`，不敏感，记观察。
- **issuer 迁移**：签名配置 issuer 切 `id.ustc.edu.cn/oidc`，服务端 `OIDC_ISSUER_ALIASES` 双 issuer 并行（`6171f41`），部署手册明确「先加别名再切、切换后重新登录」——无回退风险。
- **claude-bootstrap 额度重置/用量**：端到端安全（见 E 节）。

## E. claude-bootstrap 新端点

- **`POST /doc/claude/quota-reset` + `GET .../quota-reset/status`**（`app/quota_reset.py`）：资格/次数全服务端裁决——学工号只取自令牌且**请求体不读**，key 由 `get_key(staff_id)` 派生（A 无法操作 B 的 Key/额度）；`client_request_id` 唯一索引幂等（重发回放不重扣）；按 staff_id 串行锁 + 入库前无 await 临界区；pending/succeeded/unknown 占次数、**只有平台明确拒绝(failed)不占**；unknown 按请求 ID 核对不直接重试；SQLite WAL、北京时间日/ISO 周分桶、池总量上限、evaluate_usage 对未知金额「宁可等也不扣」。**平台适配未就绪前 `QUOTA_RESET_PLATFORM` 为空、功能不启用**。质量极高。
- **`GET .../usage` 代查**（`get_usage(staff_id, key_id)`）：key_id 派生自令牌、格式白名单、缓存键 `(staff_id, key_id)`，防跨用户。
- **DPoP /report 修复**（`d06cb82`）：htu 按各自端点公网地址校验（`public_report_url`），有测试；`usage` 端与 bootstrap 端点各自对。

## F. 密钥与敏感材料

- 四仓库工作树 + **本次新增 git 历史**：未发现私钥、令牌、client_secret、口令（仅钥匙串/环境条目名引用）。updates 0.2.103 只含 sha256/清单/签名/appcast/map（map 跳转全指向 seafile 直链，格式符合 `validate-update-map.py` 白名单）。claude-bootstrap `.env.example` 全占位符、`.env` gitignore。
- CI 变更（bash 3.2 空数组兼容、rsync 补缺失包+哈希核对、凭证仍走钥匙串/环境）无泄露。

## G. 待跟踪（非本发行阻塞）

1. **ECNU**：`@eduwork/dsh-mail` 升级 nodemailer/mailparser 后重新发布，再锁新版本（R8）。
2. **上游**：remote-access 的 id_token 撤销窗口 / http 明文部署 / RELAY_CLIENT_IP_HEADER 伪造（R2/R3）、calendar ICS 大小上限与事件展开（R4）、ptc 预设如未来调整默认（R6）。
3. **供应链**：Electron 44.5.1 的 undici（开发期）与 eMudhra 告警，随下次 Electron 升级吸收；`DEPENDENCY-ADVISORIES.md` 已跟踪。
4. **操作**：Global 互斥体在标准 Windows 账户下实测（R7）；若未来启用 remote-access，需先在 DSH 侧复核 loopback /api 路由的 Peer 鉴权再放行。

## H. 与既有文档衔接

- 本报告与 `SECURITY-AUDIT-2026-10-05.md`（全项目）、`-10-17.md`（发行仓增量）、`2026-10-21.md`（全量）构成审计主档。
- 2026-10-24 复核修订：更正版本基线（原文把 0.2.104 候选写成 0.2.103）、补 R8 邮件插件、更正预设标记文件权限描述、补老用户 PTC 情况、移入 `docs/audits/`。
- 0.2.103 发版（`92b0ee2`，锁 EduWork `eb2d6433`）已包含 10-21 修复 `f8c3f7eb`、`02726340`、`90a930cd`（已逐个核对为其祖先提交），与 A 节一致。

## 处理建议（按优先级）

1. **无需紧急修复**：已发布的 0.2.103 与 0.2.104 候选都没有默认可达的高/中可利用项（邮件插件 R8 默认停用）；R1 已实证不成立。
2. **本周期内**：把 R5（notifications 已随发行）结论并入日常回归；补 Electron/undici 升级跟踪（G2）。
3. **随上游**：R2/R3/R4（remote-access、calendar 若后续引入发行才触发）。
4. **运维**：R7 Global 互斥体标准账户实测；配额/用量端点已上线，注意监控 SQLite 文件与日志（不落凭据）。

## 记录（2026-10-24）

- 审查基线：TokenWorks 0.2.104 候选 `fb1f8fc`（已发布 0.2.103 为 `92b0ee2`） / EduWork 0.4.7 `17417012` / claude-bootstrap `f81658b` / updates `ec4a750` / DSH rc.3 `1f81c047`。
- 子代理结论与实证测试均在本会话完成；remote-access R1 的降级判定基于 WHATWG URL 规范化链的 node 实证（非静态推断）。
