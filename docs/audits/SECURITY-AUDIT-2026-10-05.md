# 全项目代码安全审计（2026-10-05）

## 范围与方法

- **发行仓 TokenWorks**（`main`）：`edition/plugins` 全部插件、`ci/`、`tools/`、`deploy/`、`.gitlab-ci.yml`。
- **核心 EduWork**（`eduwork-core-020`）：`dsh-electron`、`dsh-host`、`dsh-desktop`（Go 更新器）、`dsh-plugins`、`packages`（OIDC、微信、知识工作室、文献等）、构建脚本。
- **服务端 claude-bootstrap**（`1019994`）：FastAPI bootstrap 服务。
- 静态人工审计，按信任边界由外向内：登录与凭据 → 更新与签名 → Electron IPC／导航／本机接口 → 服务端 → 处理文件与子进程的插件 → CI 与密钥。全仓检索危险调用（子进程、`innerHTML`／`eval`、路由、路径处理）后逐处阅读，并检索已提交的密钥。
- **补充审计（同日第二轮）**：DSH 上游 rc.2（`639ed01`）的 Host Web 服务与 `connection` 信任边界、桌面 Host 进程；`client-ui-conversation-brand`、`client-ui-agent-preset-product`、`client-ui-skill-live` 构建产物；Go 组件（启动器、安装器、Wails 候选外壳）；三个仓库全部 git 历史的密钥与敏感文件；随包 npm 依赖锁的漏洞扫描（`npm audit`），并在已安装的 0.2.5 正式包中核对实际版本；全部上游的版本变化（见文末）。
- **仍未覆盖**：DSH 上游的沙箱与审批策略等其余部分（随上游维护）；动态测试与渗透。服务器 `.env` 与 nginx 配置不在仓库内，相关项标为“待核对”。

## 结论

第二轮发现 **1 项高危**：微信插件的本机 HTTP 接口没有鉴权（H1），发版前必须修复。其余客户端安全基础扎实；另需处理随包 Electron 落后的安全补丁（P1）、服务端部署配置（S1、S2），以及在 Windows 代码签名之前完成的 CI 加固（C1）。

| 编号 | 级别 | 位置 | 问题 | 建议 |
| --- | --- | --- | --- | --- |
| H1 | **高** | 核心 `packages/dsh-wechat/src/index.ts:265-400`（上游 pan17/dsh-wechat 相同） | DSH 的 `webServer.register` 路由本身不鉴权，上游约定每个路由先调用 `connection.requestRejection()`（检查 Host/Origin，防 DNS 重绑定，再校验登录 Cookie），DSH 自己的 `/api` 和 open-in-app 都这样做。微信插件注册的 10 个路由都没有调用：Host 监听 `127.0.0.1` 的随机端口，本机任何进程（包括 Linux 多用户机器上的其他用户），以及经 DNS 重绑定的网页，都能直接：① `POST /wechat/api/relogin` 重置绑定，再 `GET /wechat/api/qr-image` 取二维码，攻击者用自己的微信扫码后成为唯一的绑定用户（W1），之后能远程驱动智能体，连审批请求也会发给他；② `POST /wechat/api/config` 改写 `baseUrl`，把机器人令牌和全部消息导向攻击者的服务器，或改写 `surfacePrompt` 往智能体提示词里注入指令、改写 `cwd`；③ 读取状态、退出登录。 | 每个路由先调用 `connection.requestRejection(req)`，被拒绝时返回 401/403；或改用自带信任检查的 `connection.fetch.register`（文件预览插件已采用）。修改类接口只接受 `POST` 加 `application/json`。同时修复 W1，并向上游报告。 |
| P1 | 中 | 核心 `third_party/dsh/candidate-v0.2.0-rc.2/desktop-probe/package-lock.json` | 随包 Electron 为 44.0.0。此后 44.1.0–44.5.1 共 5 个版本移植了 Chromium、V8、ANGLE、Skia、PDFium、Dawn 的安全修复。应用内置浏览器工具会打开任意网页，Chromium 漏洞因此可从外部网页触达。 | 升到 44.5.1：DSH 声明的范围是 `^44.0.0`，可在核心锁内单独升级，打 dev 包回归。 |
| D1 | 中 | 随包 `pnpm` 11.7.0（DSH npm Runtime 锁，`dsh-tool-workspace-dependencies` 交给智能体使用） | 智能体在工作区里用它安装依赖。11.11 之前的版本在安装不可信仓库时，存在 lockfile／tarball 路径穿越写文件、经 `pnpm-workspace.yaml` 代理设置外泄环境变量等问题（GHSA-qrv3-253h-g69c、-vx52-2968-3vc6、-c59q-g84q-2gj5、-vq4v-j7r6-jq4m）。 | 跟进 DSH 升级；可评估在核心 Runtime 锁里覆盖为 11.11 以上，需回归工作区依赖工具。 |
| S1 | 中（待核对） | claude-bootstrap `app/main.py` `_client_key`、`.env` `TRUST_FORWARDED_FOR` | 限流在鉴权前按来源 IP 计数（默认 30 次／分钟）。服务在 nginx 后面，若 `TRUST_FORWARDED_FOR=false`，所有用户共用 nginx 一个 IP、一个计数桶：任何人不需登录即可每分钟发 30 个请求，让全校的配置刷新都返回 429；用户多了以后正常刷新也会触发。 | nginx 用 `proxy_set_header X-Forwarded-For $remote_addr` **覆写**（不是追加），再设 `TRUST_FORWARDED_FOR=true`；核对线上值。 |
| S2 | 中（待核对） | claude-bootstrap `app/main.py` 调试中间件 | 固定网关 Key 部署必须用 `ENVIRONMENT=development`，此时**未设置 `DEBUG_HTTP` 就默认开启**调试日志：逐条打印请求头与响应体。敏感字段已掩码，但掩码保留网关 Key 的前 6 位和后 4 位，并记录用户 IP 等请求头。 | 核对线上 `.env` 已设 `DEBUG_HTTP=false`；建议把默认改为关闭，只在显式开启时打印。 |
| S3 | 低 | 服务器 nginx `conf.d/tokenworks-campus.conf` | 校园网检测用 `geo $http_x_real_ip`，无条件采信请求自带的 `X-Real-IP`，校外用户可伪造该头被判为校内（只影响提示，不涉及鉴权）。 | 改为只在来源是前置代理时采信该头（同 S1 的 map 变量）。 |
| W1 | 中（条件） | 核心 `packages/dsh-wechat/src/bridge/bridge.ts:1157` | 微信远程入口按“第一个发来消息的用户”绑定（重置绑定后同样如此），没有使用扫码登录时已拿到的 `ilink_user_id`。如果 iLink 平台允许扫码人以外的用户给这个机器人发消息，抢先发消息的人就能远程驱动智能体（可读写工作区、发起需审批的操作）。 | 绑定固定为扫码返回的 `ilink_user_id`，其他发送者一律忽略。 |
| C1 | 中（前瞻） | GitLab Windows Runner #88、`.gitlab-ci.yml` | 为跑 MR 检查，Runner 已取消“仅受保护分支”。任何有 Developer 权限的人都可以推一个分支，改写 CI 让任意作业跑在这台机器上。10-08 之后签名证书将配置在这台 Runner 上，届时普通分支也能拿证书给任意程序签名。 | 上代码签名前：给签名作业单独的受保护 Runner（或恢复保护），签名只在标签或受保护分支执行；MR 检查用另一台不带证书的 Runner。 |
| A1 | 低 | 核心 `dsh-electron/scripts/assemble-linux.ps1` 生成的 `install-desktop-entry.sh` | `Exec` 少一层反斜杠转义，路径含 `\` 时启动项失效；`Icon=`／`Exec` 没有处理换行，目录名含换行时可在 `.desktop` 中多写配置项。目录由用户自己命名，不跨越权限边界。 | 目录名含换行或 `\` 时拒绝安装并提示改名。 |
| L1 | 低 | TokenWorks `ci/create-release.sh:28` | 发布令牌放在 curl 命令行参数里，执行期间本机其他进程可通过进程列表看到。 | 与 `ci/release.sh` 一样用 `-H @-` 从标准输入传入。 |
| L2 | 低 | 核心 `dsh-electron/src/native-desktop-bridge.mjs` 菜单 | 正式版的“视图”菜单保留“开发者工具”。用户可能被诱导在控制台粘贴代码，以应用页面的权限调用 Host 接口。 | 正式通道去掉该菜单项，或改为只在诊断模式提供。 |
| D2 | 低 | 核心 `packages/dsh-mail`（mailparser 3.9.23、nodemailer 9.1.1／10.0.1） | 地址解析存在二次复杂度和回溯 DoS（GHSA-v53p-9fqp-m79j、-prgh-xp8r-p3m5 等）：启用邮件助手后，一封特制邮件可能让 Host 长时间占满 CPU。该插件在词元工坊中默认关闭。 | 升级到 mailparser 3.9.35、nodemailer 10.0.15。 |
| D3 | 低 | 核心 `packages/dsh-knowledge-studio/packages/artifact-services/templates/node-environment/package.json`（上游相同） | Studio 视频渲染环境用 `overrides` 把 fast-uri 固定在 3.1.5（有 6 个已公开漏洞）。0.2.5 正式包的两份模板锁都是 3.1.5。10-03 审计 M1 只同步了 Knowledge Studio 主锁到 3.1.8，没覆盖这里。实际只在本机打包 Remotion 时由 ajv 使用，难以利用。 | 覆盖版本改为 3.1.8，重新生成锁；更正 BACKLOG 中 M1 的说法。 |
| D4 | 低 | 随包 `@deepseek-ai/libreoffice-kit` 内的 fflate 0.8.2 | 解析畸形 ZIP64 时可能死循环（GHSA-px8p-9vwx-vf98），打开特制的 Office 文件可能卡住转换。`http-cache-semantics` 的告警只影响共享缓存场景，与本应用无关。 | 跟进 DSH 升级。 |
| A2 | 正确性 | 核心 `dsh-host/content-updates.mjs` `prepare()` | 缺少密钥环时，报错先显示“无法读写配置或更新文件”，中文密钥环提示排在后面，会误导用户。 | 本机环境错误原样抛出。 |
| K1 | 已接受 | 服务端固定网关 Key 模式 | 所有登录用户拿到同一把网关 Key，可以在应用外使用；只能整体轮换，无法单独吊销某个用户。负责人此前已决定接受（v1 决策）。 | 维持；服务端已有短期 JWT（B 路）可选，网关支持后切换。 |
| K2 | 已知 | 核心 `packages/dsh-wechat` | 微信令牌以明文文件保存（Unix 权限 0600），未接入系统钥匙串。已在 BACKLOG 跟踪。 | 维持跟踪。 |
| A3 | 已知，接受 | `dsh-mermaid` `lib/client.js:288` | SVG 用 `innerHTML` 插入；只允许 `strict`，标签经 DOMPurify 清理，没有脚本执行路径。但外部图片仍会加载，模型输出可借此发出外部请求。rc.2 的对话 Markdown 本身已加载远程图片，不新增暴露面。 | 维持。 |

## 已核对、做得好的部分

- **OIDC 登录**（`packages/dsh-oidc`）：PKCE 只用 S256；`state` 一次性使用并逐项比对 Host／Origin／路径；nonce、RS256 加 `kid` 验签，精确比对 issuer、aud、azp，并校验 `at_hash`；全部请求禁止重定向并设超时；回调只监听 `127.0.0.1`，超时后关闭；授权响应的 `iss` 参数按 RFC 9207 校验。
- **本机凭据**：令牌保存在用系统加密（Keychain／DPAPI／libsecret）的保险库，Linux 拒绝退回明文。本机接口只监听 `127.0.0.1`，需要 32 字节随机 Bearer 令牌（常量时间比较），拒绝带 `Origin` 的请求，限制请求体大小，引用名有白名单。
- **Electron**：窗口启用 `contextIsolation` 和 `sandbox`，关闭 `nodeIntegration`；IPC 校验发送方是主窗口的主框架；导航只允许 `dsh-app://app|shell`，http(s) 交给系统浏览器，其他协议和带凭据的 URL 一律拦截；权限请求默认拒绝，只放行麦克风和剪贴板写入。
- **更新链路**：内容更新用 Ed25519 签名加 sha256 摘要，有防降级（记录最高修订号）、技能文件路径过滤（禁止 `..`、设备名、可执行文件）和原型污染检查。Windows 更新器（Go）用 Ed25519 验证清单；ZIP 拒绝 `..`、绝对路径和盘符，只解压普通文件，创建文件用 `O_EXCL`，不跟随符号链接。差异包逐文件校验 sha256，失败退回完整包。Mac 使用 Sparkle 签名。
- **文件预览**：预览票据是 24 字节随机令牌，30 分钟有效，每次打开都重新核对 realpath 是否仍在工作区内；响应带 `CSP: sandbox; default-src 'none'` 和 `nosniff`；HTML 与 Office 预览放在 `sandbox=""` 的 iframe 中。媒体、图片编辑和技能管理插件都按 realpath 检查是否在工作区内，用 `wx`／`O_EXCL` 写文件，并检查 inode 防止替换。
- **子进程**：全仓使用 `execFile`／`spawn` 加参数数组，没有 `shell: true`；Python 用 `-I` 隔离模式启动；macOS 用绝对路径调用 `/usr/bin/open`、`hdiutil`。
- **前端**：除 Mermaid 外没有 `innerHTML`、`dangerouslySetInnerHTML`、`eval` 或 `new Function`。
- **bootstrap 插件**：网关地址强制 HTTPS，禁止带凭据或片段；自定义请求头不得覆盖 `authorization`、`cookie`、`host` 等；报错只含键名、不含取值。
- **服务端鉴权**：JWT 只接受 RS256，显式拒绝 `none` 和对称算法；必需 `exp`、`iss`、`sub`、`aud`；校验 scope 和客户端白名单，按 `ryzxztdm` 声明准入；支持 DPoP 并校验 `ath`、`jti` 防重放；审计日志对 sub 加盐哈希；限流的计数桶数量有上限。
- **仓库密钥**：三个仓库的当前文件和**全部 git 历史**（TokenWorks 638、EduWork 652、claude-bootstrap 52 个提交），检索私钥、云服务密钥、GitLab 令牌、`client_secret`、口令等模式，命中的只有测试假值（`synthetic-*`、`OPAQUE_*`、`FIXED-GATEWAY-KEY`），也从未提交过 `.env`、`.pem`、`.p12` 等文件。CI 中的只读令牌通过标准输入传入；MR 流水线只接受本项目分支，排除 fork。
- **Host 连接与上游信任边界**：DSH `/api` 路由先检查 Host/Origin 再校验登录 Cookie。Electron 外壳只给主窗口、带 `dsh-app://app` Origin 的 WebSocket 附加 Cookie，其他来源一律取消；Host 地址必须是 `127.0.0.1`。文件预览的旧路由靠 24 字节随机票据保护。
- **构建产物与 Go 组件**：三个大的界面构建产物只在打包进来的第三方库里出现 `innerHTML`（React 服务端渲染）和 `new Function`（cordis schemastery 读取 Host 下发的 schema），数据来源可信。Windows 安装器创建快捷方式时，路径经环境变量传入 PowerShell，不拼进脚本；Go 子进程一律用参数数组。
- **本版新增**（宠物、Mermaid、复制路径、`vendorPackages`、Linux 托盘与桌面入口）：见上表 A1–A3，其余无问题。宠物和 Mermaid 的路由只放行固定文件。这两个路由同样没有调用 `requestRejection`，本机进程无需 Cookie 就能访问，但返回的只有运行／等待状态和公开的 mermaid 脚本，不构成实际风险；修 H1 时一并补上检查。上一版报告称这些路由“不监听网络端口”，此说法不准确：Host Web 服务监听在 `127.0.0.1` 的随机端口上。`vendorPackages` 要求精确版本加 sha512，只写入列出的文件；DBus 检测用固定参数并设超时。

## 处理建议与顺序

1. **发版前必须修复**：H1 微信接口鉴权（连同 W1）；P1 Electron 升到 44.5.1。
2. **立即核对**（负责人在服务器上，不需改代码）：S1 nginx 的 XFF 与 `TRUST_FORWARDED_FOR`；S2 `DEBUG_HTTP=false`；顺带关闭 2026-10-03 审计遗留的 M2（同步脚本是否为新版）。
3. **本版修复**（小改动）：D2、D3、A1、A2、L1。
4. **代码签名之前**：C1 Runner 隔离。
5. **跟进上游**：D1、D4 随 DSH 升级；H1、W1 向 pan17/dsh-wechat 报告；L2。

## 处理状态（2026-10-05）

| 编号 | 状态 |
| --- | --- |
| H1、W1 | 已修复（核心 `eacccc3`），待 dev 包验收；2026-10-05 已邮件私下报告上游维护者（仓库未开启私密漏洞报告），待其修复后再公开细节 |
| P1 | 已修复（核心 `97c3a16`，Electron 44.5.1），待 dev 包验收 |
| D2 | 已修复（核心 `801908c`、`7d65c48`） |
| D3 | 已修复（核心 `7d65c48`）；复核确认该模板锁不在产品中安装，实际未随包 |
| A1、A2 | 已修复（核心 `c2ca060`） |
| L2 | 已修复（核心 `8c8e0da`），dev 包保留开发者工具 |
| L1 | 已修复（发行仓 `8ed811e`，`create-release.sh` 与 `publish-release.sh`） |
| S2 | 已部署：代码默认关闭（claude-bootstrap `1eea30f`），线上 `DEBUG_HTTP=false` |
| S1 | 已处理：nginx 新增 `map $remote_addr $bootstrap_client_ip`（仅信任前置代理 210.45.67.71 的 `X-Real-IP`），`/claude/` 用它覆写 XFF；`.env` 设 `TRUST_FORWARDED_FOR=true`，容器内已核对 |
| S3 | 已处理：校园网检测改为 `geo $bootstrap_client_ip` |
| C1 | 代码签名之前处理 |
| M2（10-03 遗留） | 已处理：服务器原为旧版同步脚本，已安装新版并核对 |
| D1 | 已缓解：核心 Runtime 锁强制使用 pnpm 11.28.2（核心 `e1d70d6`）；插件管理器用到的 view／add／install／remove 已回归。DSH 上游修复后撤回覆盖 |
| D4 | 已缓解：核心 Runtime 锁用 overrides 把 libreoffice-kit 的 fflate 升到 0.8.3，待 dev 包验收 Office 转换 |
| K1、K2、A3 | 维持 |

核心锁更新为 `5a236a3`。

## 上游版本变化（2026-10-05 核对）

| 上游 | 锁定 | 当前最新 | 说明 |
| --- | --- | --- | --- |
| DeepSeek Harness | 0.2.0-rc.2（`639ed01`） | 0.2.1-alpha.1；master 已领先 266 个提交 | alpha 维持暂缓（等 EduWork 适配）；rc.2 之后没有标注为安全修复的提交。 |
| EduWork 公版（ecnu/EduWork） | 0.4.1 + 本校补丁 | 0.4.1；`main` 领先合并基点 22 个提交（`c47313c`） | 其中多项与本校补丁等价（OIDC 禁止重定向、时间错误提示、Node 模式隔离、fast-uri 主锁、配置文件打开、机构作用域插件），git 无法自动识别为同一改动。尚未吸收：界面语言跟随 DSH（#92 等）、macOS DMG 清理与单实例修复、搜索会话持久化移植、通知跟随会话选择、内置技能卡片的发布方文字。建议单独做一次同步评估。 |
| Electron | 44.0.0 | 44.5.1 | 含 Chromium 安全移植，见 P1。 |
| Node.js（随包） | 24.18.0 | 24.21.0 | 24.19–24.21 均不是安全版本；已随本次发版升级到 24.21.0（核心 `cdc6b69`）。 |
| Sparkle | 2.10.0 | 2.10.0 | 无变化。 |
| mermaid（dsh-mermaid 随附） | 11.16.1 | 12.1.0 | 已升级到 12.1.0，固定 dagre 布局保持排版（见 docs/MERMAID.md）；同时去掉 `lodash-es@4.17.23`。 |
| dsh-mermaid（AKS1st） | `2708cdf`（v0.5.0） | 同 | 无变化。 |
| 桌面宠物（JP-Shi） | `eb61536` | 同 | 无变化。 |
| `/btw`（MichengAI） | 0.1.15 | 0.1.15 | 无变化。 |
| 微信（pan17/dsh-wechat） | 0.9.6（`d05e69f`） | 同 | 无变化；H1 上游同样存在，已私下报告。 |
| 文献（SihanLv/dsh-literature） | 0.1.2 | 0.1.3 | 已核对：0.1.3 只是适配 DSH 0.2.0-rc.2 依赖并修正全文工具返回字段，EduWork 维护的 `@eduwork/dsh-literature` 0.1.2 已包含相同改动，无需升级。 |
| pnpm（DSH Runtime） | 11.7.0 | 12.9.1（11.x 修复版 ≥ 11.11） | 已强制升级到 11.28.2，见 D1。 |
| mailparser／nodemailer | 3.9.23／9.1.1 | 3.9.35／10.0.15 | 见 D2。 |
