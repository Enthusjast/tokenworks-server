# 待办

核对于 2026-11-13。当前正式版为 [0.2.201](releases/0.2.201.md)，基于 DeepSeek 官方桌面；下面 0.2.10x 各节是旧底座时期的记录，其中仍未结案的问题要在新底座上重新确认是否存在。（以下为 2026-11-02 的原说明）当时的正式版为 [0.2.107](releases/0.2.107.md)；之后现有功能只做问题修复，0.2.108 起重点对接 MCP、技能、插件和科研模式。各版交付内容与验证范围以 [发布说明](releases/) 为准；本文只记录**尚未结束**的事项。“已发布”和 CI 通过不等于真实场景已验收。

2026-10-23 精简：已结案的问题、各版发布经过与旧安全审计清单已删除，原文见提交 `28390aa` 中的 `docs/BACKLOG.md`。

## 凭据文件明文可读（11-29 记，11-30 负责人定：暂缓，后面在 holdfast 项目里做）

`$DSH_HOME/.credentials.yaml`（`dsh-credentials-local`，0600 明文）里有学校登录的令牌、「使用个人模型」的 API Key、邮箱授权码、MCP 密钥。沙箱只限制写，一条不需要审批的智能体命令就能读走。网关会话密钥已移出这个文件（[GATEWAY-SESSION-SECRET.md](planning/GATEWAY-SESSION-SECRET.md) 选项 b），其余凭据仍在。

- **负责人 2026-11-30 定**：先放在待办，暂时不做；后面在 holdfast 项目里统一做硬件绑定、密钥轮换等。在那之前不换凭据库，也不在补丁里给沙箱加读取限制。
- 不向 DSH 上游提 issue（负责人 11-30 定）。本机的草稿 `dsh-desk/notes/upstream-prs/issue-sandbox-reads-browser-session-secret.md` 只作记录。
- 当时列过的方向，供 holdfast 参考：换成系统凭据库（选项 a），带一次性迁移和回退；在本仓补丁里让沙箱禁止读 DSH 数据目录（没有评估过三个平台的沙箱能否做到）。
- 局限要先评估：Windows 的 DPAPI（Electron `safeStorage`）对同一用户的任何进程都能解密，挡不住同用户的智能体命令；macOS 钥匙串按应用签名限制，别的程序读取会弹窗；Linux 无密钥环时退回明文。
- 手机远程的包装密钥（`tokenworks-remote`，经 `safeStorage`）在 Windows 上有同样的局限，一并评估。

## 供应链（11-19 起记）

12-14 底座换 DSH 0.3.0-rc.2 与插件供应链检查（报告 `dsh-desk/DSH-0.3.0-RC2-ASSESSMENT.md`、`dsh-desk/SUPPLY-CHAIN-CHECK-2026-12-14.md`，不入库）。负责人 12-14 定 0.3.2 用 rc.2，以下 MR 均已合入 dev：
- [x] **!253 底座 → DSH 0.3.0-rc.2**（`3c8592f5`）：补丁在 rc.2 上重做，3 个冲突都是生成物；工具链、第三方 npm 包与 rc.1 相同。「自动电脑操作」（CUA）rc.2 起是内置插件，负责人定**保留、默认关闭**，不加进 `distribution-policy.json`。oidc 的 `check-dependency-lock` 要求官方开发依赖版本等于 `desktop.lock.json` 的 `version`，以后换底座要在同一个 MR 里改 oidc 的开发依赖。
- [x] **!254 归档 1.8.1 → 1.8.2**：批量删除整批记账；构建期补丁的级联删除跟着传新参数。
- [x] **!255 微信合并 pan17 0.17.2**：卡片不再 30 分钟自动撤回，设置页去掉「卡片超时」；0.17.1 的「接口前缀」按学校预配置从简不引入。微信在 `PLUGIN-UPSTREAMS.md` 里改回「挑着搬」。
- [x] **!256 糯籽 v1.2.0**：作者图集自带独立的朝左小跑，跳跃高度 54；桌宠插件给上抬加了封顶（窗口头顶只留 64 像素）。
- [x] **!258 插件基线刷到 rc.2**：随包插件 `LOCK.json` 审计基线和官方开发依赖改到 0.3.0-rc.2，peer 范围补上 `>=0.3.0-rc.1 <0.4.0-0`；自研界面包（失败报告、模型、远程、用量）的 zod 升到 4.6.6 重建，oidc 的 zod 声明改为 4.6.6。随包运行依赖不变。本机 npm 11.6.2 重算锁时会剪掉别的平台的可选依赖（文献锁丢了 `@emnapi/core`、`@emnapi/runtime`，CI 的 npm 11.21.3 报 EUSAGE），以后重算插件锁要用 CI 同版本的 npm 核对 `npm ci`。
- [x] **!260 随包 Python → 20261201**（OpenSSL 3.5.10、libffi 3.8.2）。20261208 起标准库扩展改为共享库，要专门测 Mac 签名，未取。
- [x] 负责人 12-14 定：zod 不升 4.6.7（只改版本号），以后跟官方底座的版本走。
- [x] 逐个核实：文献 fast-xml-parser、node-html-parser，mermaid 的 DOMPurify 两条公告在我们的用法下都打不到；邮件实际打包的依赖没有命中公告；知识工作室运行依赖里没有 undici。
- [ ] 随 0.3.2 测试包验收：
  - 底座：109 整包安装、207 和 0.3.1 应用内更新、nightly 渠道；「内置插件配置」里 CUA 开关（macOS 授权弹窗、Windows 助手签名与 SmartScreen、开关后的行为）；0.3.2 → 0.3.1 降级能启动；`tools/probe-*.mjs` 在 rc.2 校园包上跑一遍。
  - 归档：一次删几十条空闲会话（含带子代理的），宿主日志没有警告、侧栏不变空白；删运行中的会话、移动一次会话。
  - 微信：扫码登录；卡片放 30 分钟以上仍在，任一端处理后两边收起；换号后旧卡片不响应；设置页没有「卡片超时」；`/s`、`/preset switch`。
  - 糯籽：往左往右拖围巾字都是正的；默认尺寸和 200% 下跳跃不被窗口顶部裁掉。
  - Python：读写 docx、xlsx、PDF 的脚本。

12-13 插件上游检查（新规则下的第一次，分类见 `docs/upstream/PLUGIN-UPSTREAMS.md`；分支 `chore/plugins-upstream-1213`，基于 `chore/dsh-0.3-port`）：
- [x] **第一类（整包跟）**：
  - 旁问 1.4.6 → 1.4.7、归档 1.8.0 → 1.8.1：只改开发依赖基线和文档，`lib/` 逐字节相同，补丁照旧；
  - 本地记忆 0.2.2 → 0.2.3：设置界面改用官方控件，审计无新 I/O；
  - 回退 0.28.0 已是最新稳定版，mermaid 上游无新提交。
- [x] **第二类（挑着搬）**：负责人 12-13 选了全部 6 条，已并入：
  - 文献 `ae52521e`（arXiv 单文件 TeX、空包或坏包退到 HTML/PDF）；
  - 宠物 `782020d2`、`2199e156`、`0847b990`（预览参数修复、可点击的插件气泡、形象选择器；ECNU 形象不随包）；
  - 邮件 `95742c64`（新邮件提醒，默认关闭；学校守卫同时管住定时检查）；
  - oidc `d507b4be`（仅 Host 可用的已验证身份属性；没有并入上游把令牌发往任意地址的 serviceURL 读取；scope 格式不对时不再挡登录）。
  - 不搬：上游的 rc.1、rc.2 兼容提交（已被本仓 0.3 适配取代）、校历课表、ECNU 吉祥物形象、oidc 头像插槽和 HTTP 测试发行者。知识工作室上游无可搬内容；oidc 没有安全修复。
- [x] **糯籽**：JP-Shi/nuozi-pet-ustc `c03e12ae`（v1.1.1）的新图集原样换入，`skin.json` 按 v1.0.7 帧表重写；上游的独立桌面窗口、握草关键帧和彩蛋是插件代码，我们不带。许可文件未变，词元工坊的具名例外仍有效。
- [x] 新邮件提醒：负责人 12-13 决定开放，`tokenworks-mail-defaults` 设置页加了「新邮件提醒」开关（默认关闭，读信关着时不能打开）。
- [ ] **可选**：`tokenworks-bootstrap` 判断换账号时可改用 `oidcAccounts.accountAuthorization`，省一次 UserInfo 请求。
- [x] **糯籽的两处毛病**（12-13 已修）：往左拖、贴右边张望时不再镜像（围巾字不再反），改用图集里朝左的第 2、10 行；完成时跳跃随帧上抬。桌宠插件新增形象字段 `oppositeRow`、`lift`。`playback: once` 时 `repeat` 不起作用是上游的既定语义，糯籽去掉了这个无效字段，其他形象不动。
- [x] **第三类（分叉）**：EduWork 与 pan17 上游没有安全修复。微信 0.17.0「卡片不再自动撤回」是功能，12-14 负责人定跟上游（!255）。
- 12-13 收尾复查（换内核分支已合入以上全部）：
  - 已是最新：DSH 0.3.0-rc.1、Node 24.24.0、pnpm 11.29.1、Chrome for Testing 159.0.8154.59、`node-addon-require-builtin` 0.1.10；旁问 1.4.7、归档 1.8.1、回退 0.28.0、本地记忆 0.2.3；mermaid、糯籽 `c03e12ae`、SihanLv/dsh-literature 没有新提交；微信最新仍是 0.17.1。
  - EduWork 12-02 到 12-12 的提交是它自己的桌面、安装、更新、日历和远程访问，没有动本仓随包插件的目录，也没有安全修复要搬；批注插件的逐字高亮是新功能，我们只用它显示旧批注，不搬。
- [ ] **Electron 44.11.5 → 44.12.2**（12-08 稳定版，发布说明没有安全条目）：按新规则可以升，但要先测 `node-addon-require-builtin` 0.1.10 认不认新版的指纹；`desktop.lock.json` 的 `electron` 和三平台 `electronSHA256` 一起改，随下一个测试包验。
- [x] ~~待负责人定：微信 0.17.0/0.17.1「卡片不再自动撤回」；糯籽往左跑要不要告知作者。~~ 12-14 已了结：微信跟上游 0.17.2（!255）；作者 v1.2.0 已自带独立的朝左小跑，换图后不用再告知（!256）。
- [ ] 随 0.3.1 测试包验收：旁问、归档按原清单走一遍；记忆设置页看深浅色和间距；桌宠形象选择弹窗（浅色、深色、窄窗口）、插件气泡悬停和点击、糯籽各动作（往左拖时围巾字是正的、完成时跳起离地）；学校账号登录、刷新一次（oidc 新记录授权范围）；邮件页打开新邮件提醒，应用放后台后给自己发一封信，看系统通知；文献取一篇单文件 TeX 的老 arXiv 论文。

11-19 核对上游后，205 已做：微信插件合并 pan17/dsh-wechat 0.16.2，底座升到 DSH 0.2.2-rc.5，pnpm 11.28.11，本地记忆 0.2.2（见 `docs/official-desktop/CICD.md` 当天记录）。按「新版本发布满两周再用」，下面几项到期再做：

- [x] **Electron 44.7.0 → 44.11.5 和内置浏览器 Chrome for Testing 157.0.8103.78 → 158.0.8127.36**：负责人 11-20 决定提前换（两者都不满两周），见 CICD.md 当天记录。打包后三平台都要验：应用能启动、插件页正常（依赖 `node-addon-require-builtin` 的指纹）、生成视频、浏览器搜索。
- [x] **归档 1.3.3 → 1.4.1、旁问 1.3.10 → 1.4.2、回退 0.22.1 → 0.23.0、pnpm 11.28.11 → 11.28.13**：负责人 11-20 决定提前升（都不满两周），审核见各插件 NOTICE.md 和 CICD.md 当天记录。
- [ ] 上面几项的测试包验收：旁问（主任务跑长工具时发 `/btw` 能看到当前这一步、思考超过 5 分钟答案能送达、关气泡即停、旁问执行命令被拒、旁问子会话不进侧栏）；归档（把打开过但空闲的会话移到别的工作区、运行中的会话被拒、移动失败回滚、诊断里重建缓存跳过已删会话、设置页页首无卡片框，深浅色都看）；回退（消息旁按钮的两种模式、输入框和图片回填、新错误提示、还原超过 8 秒时的提示、用 0.22.1 时期的旧会话带文件回退、自动清理开关）。Windows 上跑一次 `tools/Check-Campus.ps1`：归档探针本机没跑，旁问和回退的探针只在临时安装的官方 rc.5 包上跑过。
- [ ] **EduWork 0.4.11–0.4.14 里可取的部分**：选中文字后批注入口被「引用文本」挡住、本机凭据解不开时保留原文件照常启动；新功能（日历与校历、首次使用引导、邮件定时只读检查、插件按需启停、外部智能体、对话侧栏浏览器）由负责人决定是否引入。
- [ ] dsh-literature 0.1.3 已在 10-15 审过；dsh-mermaid、糯子都是最新。

11-20 复查（之后负责人决定把上面几项一并升了）：DSH 没有 rc.5 之后的新发布；Node 24.22.3、Electron 44.11.5、Chrome for Testing 158.0.8127.36（稳定通道）都是最新；EduWork 仍是 0.4.14；随包依赖 11 月以来没有新的安全公告未覆盖。微信插件 dsh-wechat 0.16.3（11-20）修了「桌面端归档过的会话收不到微信回复」，负责人决定不等两周，随 205 合入。

11-21 发版前复查（205 供应链改动已随 !78 合入 dev）：
- 底座和工具链都是最新：DSH 仍以 0.2.2-rc.5 为最新发布（master 上之后的提交未发版；「clean 清掉会话」那条只涉及开发环境的 `.desktop-build`，与我们无关）；Electron 44.11.5 是 44 系列最新（45.4.1 不跟），Chrome for Testing 158.0.8127.36 是稳定通道最新，Node 24.22.3 是 24 系列最新，pnpm 11.28.13 是 11 系列最新（12.x 不跟），`node-addon-require-builtin` 0.1.10 是最新。
- 引入的插件与上游一致：微信与 pan17/dsh-wechat 最新提交 `44588bc0`（0.16.3）相同；旁问 1.4.2、归档 1.4.1、回退 0.23.0、本地记忆 0.2.2 在 npm 上没有更新的版本；dsh-mermaid、糯籽、SihanLv/dsh-literature 上游没有新提交。
- EduWork 那边有更新的包：文献 0.1.7（我们 0.1.4）、邮件 0.2.5（我们 0.2.3）、桌宠 0.1.5（我们 0.1.2）。看过相关提交，没有安全修复：新邮件提醒、桌宠通知气泡和花狮娘形象是新功能，文献修了 arXiv TeX 提取，其余是适配 rc.1、rc.2 的版本和依赖声明，不改代码。归入上面「EduWork 0.4.11–0.4.14」一项由负责人决定，不挡 205。0.4.14 之后的提交（自动审批、日历、远程访问上下文等）也是新功能。
- 安全公告：11-18 以来新发布的 25 条 npm 安全公告（next、effect、js-toml、aedes、各类 MCP 服务器等）与 rc.5 锁文件、本仓插件都对不上。这次比对的是锁文件，下一个测试包出来后再扫一次包内实际带的版本。
- 205 发版前还差的是上面「测试包验收」一项：三个平台各验一次启动、插件页、生成视频、浏览器搜索，旁问、归档、回退按清单走一遍，Windows 上跑 `tools/Check-Campus.ps1`。

11-29 复查（报告在 `dsh-desk/SUPPLY-CHAIN-CHECK-2026-11-29.md`，不入库）。负责人决定把三项安全修复现在就做，不等两周，见 `docs/official-desktop/CICD.md` 当天记录：
- [x] 内置浏览器 Chrome for Testing 158.0.8127.36 → 158.0.8127.88（11-23，严重级修复）。
- [x] 随包 Python 换 python-build-standalone `20261124`（expat 2.11.0 修 3 个漏洞），pypdf 7.0.1 → 7.2.0（5 条内存耗尽公告，其中 3 条 11-18 发布，11-21 复查只比对了 npm 锁文件，漏掉了）。以后复查要把随包 Python 组件一起查。
- [ ] 上面两项的测试包验收：三个平台各验一次浏览器搜索；随包 Python 跑一个读写 docx、xlsx、PDF 的脚本。
- [ ] 到期再看、都没有安全修复：Electron 44.11.6（12-08 后，要先测 `node-addon-require-builtin` 0.1.10 认不认它的指纹）；pnpm 11.29.x（12-06 后，带一批安全加固，11-28 的两条 pnpm 公告我们不受影响）；微信 0.17.0/0.17.1（12-06/12-09 后，卡片不再自动撤回，和我们 11-26 的卡片计时加固改的是同一块，要不要跟由负责人定）；归档 1.5.0、回退 0.24/0.25、旁问 1.4.3 主要是适配 DSH 0.2.3，跟底座一起升。DSH 只出了 0.2.3-alpha.1～3，不跟。
- `node-addon-require-builtin` 0.1.10 只在 npm 上，GitHub 仓库停在 0.1.9，看不到源码，待负责人决定是否向官方要。

## 新建会话失败：`ctx.agents.roots is not a function`（11-20 记）

负责人 11-20 转来截图：「新建会话失败：gateway/internal: failed to create session: TypeError: ctx.agents.roots is not a function」，已有会话正常显示。版本、平台、复现步骤未知。

已查：
- 官方在 0.2.2-rc.2 删除了 `AgentRegistry.roots()` 和 `isOwnedBy()`（升级说明 `docs/upgrade-guide/v0.2.1-rc.3/subagent-runtime-ownership`）。0.2.201–0.2.204 的底座是 rc.2、rc.3，都没有这个方法。
- 锁定的官方源码、本仓全部插件、已安装的 0.2.204 Mac 包（`app.asar`、`runtime`）里都没有 `agents.roots()` 的调用。调用方在安装包之外，即用户数据目录里自己装的插件。
- 新建会话时底座依次调用各插件的 `agent/created` 监听，任何一个抛错都会让创建失败，报错原文就是截图这一句。已打开的会话不走这一步。
- 旧版官方源码里调用它的包：0.2.1 系列是 `claude-code-mods`、`tool-goal`、`user-questions`，0.2.2-rc.1 多了 `action-cards`、`creation-recommendations`、`plugin-recommendations`。除 `claude-code-mods` 外安装包都自带，用户装的旧版会在 204 启动时被摘掉；官方包的依赖声明写死版本号，不给版本豁免装不上。所以更可能是第三方插件：没有声明 `engines.dsh` 或 DSH 依赖的插件，兼容性检查无从判断，会直接装上。从 0.2.109 升级时的旧插件自动重装（`workbench-native/lib/plugin-migration.js`）也靠同一个检查。
- 错误上报不收这类失败（10-21 至 11-20 共 5 万多条里没有 `roots`，也没有 `gateway/internal`），所以无法从上报判断有多少人遇到。

已做（分支 `fix/agents-roots-compat`）：用户自装插件的出错隔离（负责人 11-20 定：不逐个补接口，也不靠版本声明，改为隔离）。
- 官方树 `vendor/cordis/src/events.ts`：事件总线加 `contain()`。每个监听都带着注册它的上下文，分发时对被认领的监听逐个兜底：抛错或 Promise 拒绝被接受后，这次分发当它不存在继续走（waterfall 接着走后面的链）。没装隔离时分发路径不变。登记在 `vendor/README.md` V28。
- `workbench-native/lib/plugin-containment.js`：认领规则是「用户装进插件配置目录、安装包不带、也不是内置校园包」的插件（按插件管理器 `listBundles` 的条目 id，含它自己加载的子插件）；只接受 `TypeError`、`ReferenceError`，插件有意抛出的错误照旧能否决操作。第一次兜住时：后台日志记插件名和报错，用插件管理器停用该插件，记到数据目录 `.tokenworks-contained-plugins.json`，错误上报记 `plugin-contained`（只有事件名和错误类别，不带插件名）。
- 监听一直不返回（负责人 11-20 要求补上）：`contain()` 可给限时，只用于有人在等的分发方式（`serial`、`parallel`）。校园插件只对 `agent/created`（新建或打开会话）限 30 秒，到时间不再等它，按同样的办法停用并提示，上报原因是 `agent-created/timeout`。没列的事件不限时，比如回合结束时跑用户脚本的钩子本来就可能很久；要加事件改 `plugin-containment.js` 的 `TIMEOUTS`。超时后那个监听仍在后台跑，停不掉。
- 提示条（右下角，与旧插件重装结果同一条）：「您安装的插件 X 与当前版本不兼容，运行时出错或没有响应，已停用……」，界面每 30 秒问一次后台。
- 没有补回 `roots()`：先前的补丁已撤掉，由隔离统一处理。`dsh-plugin-memory` 0.10.0 在 205 上会被停用并提示，而不是继续能用。

- [ ] 真实应用验收（没做）：测试包上装 `dsh-plugin-memory@0.10.0`，新建会话应成功，右下角出现停用提示，「插件」页里它是关闭状态，`tokenworks-host.log` 有 `tokenworks-plugins: contained …` 一行。
- [ ] 桌面后台没有热重载时，停用要到下次启动才生效，这期间仍由隔离兜着；这一点只读了代码，没实测。
- [ ] 拦不住的：同步死循环、`agent/created` 以外的事件里一直不返回、改全局状态、原生模块崩溃、不抛错的算错。
- [ ] 30 秒是估的：自装插件在新建会话时做慢初始化（读大文件、联网）超过 30 秒会被当成没响应而停用，真实应用里看一下有没有误伤。
- [ ] 官方完整类型检查没跑：`events.ts` 属于引入的框架代码，用它自己的配置检查；本机只跑了 `packages/core/agent` 的 97 项测试和 `workbench-native` 的测试。

**原因已确认（11-20，报告人停用后恢复）**：第三方插件 `dsh-plugin-memory` 0.10.0（npm，不是内置的 `@eduwork/dsh-memory`）。它在 `agent/created` 里用 `ctx.agents.roots()` 区分主智能体和子智能体。0.10.0 没有声明 `engines.dsh`，DSH 依赖只写了 `dsh-skill`、`dsh-system-prompt` 的 `^0.1.2-alpha.1 || ^0.2.0-rc.1`，rc.3 落在范围内，兼容性检查放行。npm 上最新是 0.20.0（11-16），声明 `engines.dsh: ^0.2.1-rc.5 || ^0.2.2-rc.2`，看声明已适配新底座；没有读它的代码，也没有实测。

- [ ] 给报告人的办法：保持停用，或在「插件」页把它更新到最新版后启用，新建一个会话验证。
- [ ] 向报告人要：版本号、系统、是否刚从 0.2.109 升级、「插件」页里自己装了哪些插件（或数据目录 `profiles/desktop/package.json`）。发 `tokenworks-host.log` 前提醒删掉带 `token=` 的行。
- [ ] 204 上的临时办法：在「插件」页逐个停用自己装的插件，停用后能新建会话的那个就是原因；卸载或等作者更新。
- [ ] 新建会话因其他原因失败（内置插件出错等）仍不进错误上报，只能靠截图发现。

## 0.2.204 计划（11-14 记）

### 用户自装的 dsh-memory 让侧栏变空、对话「丢失」（11-15 记，优先）

一位同学反映 201、203 更新后各「丢」了一次对话（Windows，0.2.203，侧栏显示「暂无会话」、没有工作区）。本地只读脚本核对：新版数据目录 46 个会话文件、`workspace.json` 9 个工作区登记 46 个会话，数据完好；日志有三次界面进程崩溃（`Desktop renderer exited: crashed`，201 两次、203 一次，崩溃前没有界面报错）。同学自装了 `dshmarket`、`@liustack/modlens`、`@changfenhuang/dsh-genui` 和 `@eduwork/dsh-memory` ^0.2.1（依赖 rc.2）。逐个停用后确认：**只要启用自装的 dsh-memory 侧栏就变空**，其他插件无关。

原因（按代码推断，未在本机复现）：npm 上的 dsh-memory 自带 `cordis.patch.yml`，改写官方 `storage-domain` 配置（`routes.local_memory: sqlite`），并插入自带的 `@deepseek-ai/dsh-storage-sqlite`（官方桌面不带）。存储配置一变，官方存储层整体重载，工作区列表等服务随之关闭重开，侧栏没能重新读出工作区。201 去掉了记忆，同学很可能之后从插件市场自己装回；203 又内置了一份，两份的实例 `memories`、领域 `local_memory` 同名冲突（同学的 `storages` 下没有 `local_memory`，内置记忆在他机器上没成功运行过）。插件市场能装到这个包，影响面可能不止一人。

已请同学：卸载可卸载的那份 dsh-memory（内置的不动），保留数据目录下的 `memory.sqlite3`；被 203 补修归档的 6 个对话到「设置 → 归档会话」恢复。

- [ ] 本机用测试数据目录装上 npm 版 dsh-memory，复现侧栏变空，确认是存储重载还是同名实例冲突。
- [x] 自带插件同名保护（11-16，随 204）。机制已查清：用户在插件页装了 npm 上的 `@eduwork/dsh-memory` 后，profile 的插件列表里有了这个名字，官方加载器按「安装包优先」取到内置的那份，套用了它目录里那份改存储的 `cordis.patch.yml`（`storage-domain` 加 `local_memory: sqlite` 路由，并插入包里没有的 `@deepseek-ai/dsh-storage-sqlite`），模块解析又优先用 profile 里的用户副本。203 的插件管理器只按 `@deepseek-ai/dsh` 的直接依赖判断「已安装」，校园包不在其中，所以 203 上仍能装。
  - 官方树 `apps/desktop-host/src/shadowed-packages.ts`：桌面后台加载 profile 之前，把与 `@ustc/tokenworks-desktop` 及其依赖（全部校园包）同名的用户包从 profile 的 `dependencies` 和插件列表里摘掉，文件和数据不动，记在 profile 目录的 `.tokenworks-released-packages.json`，日志 `tokenworks-plugins: released profile packages the product bundles: …`。官方包不处理。
  - 提示：插件提示条说明「{名字} 已内置在词元工坊里。您自己安装的那份与内置的冲突，已停用」，看过后同一次停用不再提示（`workbench-native/lib/released-packages.js`）。
  - 旧版插件迁移不再装产品已内置的包。
  - 没做的：安装时直接拒绝。把校园包写进 `@deepseek-ai/dsh` 的依赖能让官方的「已安装」判断拦下，但插件管理器会把它们列成「安装包自带、可开关」的插件，打开开关会再套一遍各自的补丁，所以不改。204 上用户仍能装，装后到下次启动前侧栏可能变空，重启即恢复并看到提示。
  - [ ] 在 204 包上用测试数据目录装一次 npm 版 dsh-memory 实测：装后重启，侧栏恢复、提示出现、记忆导入日志 `tokenworks-import: user-memories found=…`。
- [x] 导入自装 dsh-memory 的记忆（11-16，随 204）：被停用后，数据目录的 `memory.sqlite3`（与 109 同一格式）经内置插件的 `importData` 导入，每次停用只做一次，原文件不改（复用 `memory-migration.js`，完成记录 `.tokenworks-user-memory-import.json`）。用户那份的表结构是按 109 推断的，没有用 npm 0.2.2 的真实库验证过，随上面的实测一起看。
- [x] 用户插件的 `cordis.patch.yml` 改官方核心条目（`storage`、`storage-domain` 等）时，安装前拦下或明确警告；`docs/THIRD_PARTY_PLUGINS.md` 补这一条。
  - 已做（11-15，随 204）：插件管理器的 `installBundle` 装完后检查补丁，按 id 改 `storage`、`storage-json`、`storage-domain`、`session-persistence-jsonl`、`credentials` 的撤销安装（新拒绝原因 `core-override`），文档第 7 节。只管安装，更新用户插件到新版本（`updateBundle`）没有加。
  - [ ] 只看补丁里按 id 指到这些条目的行；用 `insert` 新加一条提供同一存储服务的、或改外层分组的，拦不住（11-15 审查发现，未处理）。
- [x] 侧栏加载工作区失败时显示原因和「重试」，不再显示「暂无会话」。
  - 已做（11-15，随 204）：工作区列表加载出错时，侧栏不再显示「暂无会话」，改为「会话列表没能加载，对话本身没有丢失。」加错误码（只有码，不显示原文），带「重试」（重新加载页面）和「重新启动」（桌面版）。八种语言都补了。注意：dsh-memory 那一次是存储被换成空的，列表加载成功但为空，这个提示不会出现；那一类已由启动时停用同名包解决。
- [x] 归档补修（`legacy-archive.js` `restoreLegacyArchive`，11-15，随 204）：
  - 导入后又续聊过的不再归档：会话最后一条消息晚于第一次导入（最早的 `imports/backup-*` 目录时间，没有则用导入记录的创建时间）就跳过。只是打开看过、没有新消息的照样归档。
  - 导入后被用户删掉的会话算「已不在」，不再算失败。11-15 Mac 同学的日志里是 `archive restored=0 failed=4`，因为算失败，每次启动都重试一遍。日志现在带上失败种类（只有错误名，不含会话号和路径）。
  - 归档数不为 0 时，插件提示条说「已按旧版的归档状态归档了 N 个对话，可在「设置 → 归档会话」里恢复」，看过一次不再说。203 上已经补过的用户（完成记录里有归档数）升到 204 也会看到这一条。
  - [ ] 204 包上用一份带归档对话、导入后续聊过其中一个的数据实测。
- [ ] 界面进程崩溃（`renderer exited: crashed`）崩溃前没有任何界面报错，日志看不出原因；评估是否收集 Electron 的 minidump 或在上报里带上当时启用的用户插件列表。

### Mac：新建会话失败，`sessionController` 不可用（11-15 记）

负责人 11-15 截图（macOS，0.2.203，停在「插件」页）：点「新会话」后弹出「新建会话失败：gateway/service-unavailable: typert gateway: session/create: active Service "sessionController" is unavailable」。侧栏的工作区还在。

已查（负责人本机 Mac，203）：
- 用户 profile 里没有自装插件，只有 `dsh-base`、`dsh-web-app`、`@ustc/tokenworks-desktop`，所以不是 dsh-memory 那一类问题。
- 应用从 11-14 19:09 起一直开着，约一天没重启，期间多半经历过合盖睡眠。
- Mac 正式版不在磁盘上写主进程日志；`tokenworks-report.json` 里没有待发或已发的上报，这次失败没有进错误上报。

推测：`sessionController` 由官方 `packages/api/session-controller` 提供，它依赖的服务（存储、Agent 循环等）重载时会暂时不可用。插件页改内置插件配置会触发重载；如果重载失败或卡住，它就一直不可用。睡眠唤醒后后台服务重启没恢复，也可能出现同样的症状。

11-15 同学的 Mac（203，macOS 26.6.2，Apple 芯片）：
- 主进程 16:29 启动，启动 2 秒就绪，之后没有睡眠唤醒，也没有崩溃记录。只有一个后台服务进程。
- 自装过官方实验插件：插件市场、会话搜索、终端（启用）；Claude Code、Codex 两个子智能体（已装，未启用）。
- 从终端启动抓到的后台输出里没有 `unavailable`、`error`、`fail`，只有模型配置的正常拉取（登录后一次 `account-changed` 撤下再装上），以及归档补修 `failed=4`。后者是导入后删掉的会话被当成失败，已在 204 改掉（见上面「归档补修」），和这个问题无关。
- 还不知道这次从终端启动后有没有复现新建会话失败。没复现就说明不是一启动就坏，要等出错时再抓。

**同学这台的原因已找到（11-15）**：profile 里装了安装包已自带的三个官方插件（终端、会话搜索、插件市场），版本是 `0.2.1-alpha.x`。npm 上这几个包的 `latest` 标签还指着 alpha 旧版，新版 rc.3 挂在 `next` 上，所以按名字装、不写版本就会装上旧版。官方加载时用户装的包优先于安装包自带的，于是旧版盖住了 rc.3，会话控制器依赖的服务起不来，新建会话就报 `sessionController` 不可用。同学把 profile 移走重建后恢复，说明就是这几个包。迁移从 202 起已跳过安装包自带的包，不是迁移装的。
- [x] 204 启动时清掉（11-15）：`apps/desktop-host/src/shadowed-packages.ts` 原来只停用与校园内置包同名的用户包，现在也摘掉版本低于安装包自带版本的官方包。只从 `dependencies` 删，`bundles` 里的启用状态保留，这样启用的就是自带那份。版本相同或更新的不动。记录里带 `reason: bundled|older`，提示条照常说明。201–203 上已中招的用户升到 204 后第一次启动自动恢复。
- [x] 装的时候就拦下：插件页或命令行按名字装安装包已自带的官方包时，拿到的是 npm `latest` 上的旧版。204 上装完到下次启动前仍会出错，重启后自动恢复。看能否在官方插件管理器里拒绝装比自带版本旧的官方包，或向官方反馈 npm 标签的问题。
  - 已做（11-15，随 204）：同一处检查，校园内置包任何版本、安装包自带的官方包比自带版本旧的，撤销安装（新拒绝原因 `bundled-package`，插件页显示「词元工坊已经自带这个插件……」，八种语言）。插件页本来就会在检查阶段拦下自带的官方包，漏掉的是命令行和模型调用的安装工具。
- [x] 没写进清单的旧副本也要处理（11-20，随 205，分支 `fix/stale-official-copies`）。一台 Windows 机器（202、204，重装到另一个盘也一样）每次启动都弹「词元工坊 无法使用」：`tokenworks-host.log` 里每次启动先有 8 行 `dsh: disabling profile plugin row "session": Plugin @deepseek-ai/dsh-session@0.2.0-rc.2 is incompatible with dsh 0.2.2-rc.3`（session、agent、agent-default-model、config-editor、session-projection、commands、system-prompt、connection），随后 81 个插件等不到服务、两个必需插件没启动。0.2.0-rc.2 是 109 及更早版本的运行时版本。204 的检查没有动作（日志里没有 `released profile packages`），而其中 session、agent 等是 `@deepseek-ai/dsh` 的直接依赖，写在清单里就会被摘掉，所以这些副本没有写在 profile 的 `dependencies` 里，是某个自装插件以普通依赖带进 `node_modules` 的。官方解析（`profile-resolution/resolver.ts` 的 `routeScoped`）对 profile 的 `node_modules` 里实际存在的目录一律优先，不看清单。
  - 已做：`shadowed-packages.ts` 加 `setAsideOutdatedCopies`，启动前把 profile `node_modules/@deepseek-ai/` 下版本低于安装包自带版本的目录移到 profile 的 `.tokenworks-outdated-packages/<时间>/`，不删除；清单里写明了不低于自带版本的精确版本的不动；日志 `tokenworks-plugins: set aside profile copies older than the shipped packages: …`。
  - 已做：启动失败弹窗原来只取报错的最后 8 行，这一类只剩「在等服务的插件 / 缺的服务」表的尾部。现在超过 8 行时保留开头两行加最后 6 行；桌面外壳从后台的输出里收集被兼容性检查停用的插件，写在报错第二行（`Plugins disabled as incompatible with this version (8): …`，英文，没有加新的界面文案）。
  - 用户反馈（11-20）：按临时办法把 `profiles\desktop\node_modules\@deepseek-ai` 改名后，204 能正常启动。本人说装过 dsh-market 和一个桌宠插件，旧副本是它们带进来的（用户口述，没拿到 `package.json`，两个插件的依赖声明没有核对，桌宠插件的包名也不知道）。
  - [ ] 修复本身（205 启动前自动移走）还没有在真实应用里验证：在测试数据目录里装上 dsh-market 和桌宠插件，确认 `node_modules/@deepseek-ai` 下出现旧副本、204 起不来，再装 dev 包看能否自动恢复。Windows 上目录被占用时移动会失败，那时保持原样。
  - [x] 核对 npm 上的依赖写法（11-20，只读了 npm 上的包清单，没有装）。结论：旧副本是桌宠插件带进来的，市场插件不带。
    - 市场类 11 个包（`dshmarket`、`dsh-plugin-market`、`@deepseek-ai/dsh-plugin-market`、`@dsh-market/plugin`、`@dsh-market/core`、`@ace-zone/dsh-market`、`@thewaifu/dsh-market`、`dsh-market-plus`、`dsh-market-ui`、`dsh-market-pro`、`dshhub-market`）的所有版本，`dependencies`、`peerDependencies`、`optionalDependencies` 里都没有那 10 个包中的任何一个。
    - `dsh-pet`（0.3.0 起到最新 0.4.9，共 19 个版本；`dsh-pet-zoo` 0.2.5 相同）的 `peerDependencies` 写着 `@deepseek-ai/dsh-llm`、`dsh-commands`、`dsh-host-webserver`、`dsh-client-connection`、`dsh-agent-default-model` 等 `^0.2.0-rc.1`，没有 `engines.dsh`。按 semver，带预发布标记的范围只匹配同一个 `0.2.0` 的预发布版，npm 上 0.2.x 又没有正式版，所以解析结果只能是 `0.2.0-rc.2`，新的 `0.2.2-rc.x` 不在范围内。包管理器自动补装 peer：这 5 个加上它们在 0.2.0-rc.2 上各自依赖的 `dsh-agent`、`dsh-session`、`dsh-config-editor`、`dsh-session-projection`、`dsh-system-prompt`，正好是用户机器上那 10 个（其中 llm、webserver 没有未满足的要求，所以没被停用，与崩溃报告一致）。
    - 用户说的「dsh-market」多半只是安装入口。具体是哪一个市场插件、哪一个桌宠插件，仍是口述加推断，没拿到用户的 `package.json`。
  - [x] 复现安装路径（11-21，本机 Mac 上已安装的 0.2.204，临时数据目录，只启动后台、没开窗口）。
    - 走官方插件管理的路径不会出问题：`dsh plugin --profile desktop add dsh-pet` 安装成功，`dsh-pet` 进了清单和插件列表，没有被兼容性检查拒绝（检查用 `includePrerelease`，`0.2.2-rc.3` 算满足 `^0.2.0-rc.1`；前一条里「按理会拒绝」的判断不对）。profile 的 `pnpm-workspace.yaml` 写着 `autoInstallPeers: false`，`node_modules/@deepseek-ai` 下没有任何官方包。
    - 同一条命令加上 `--config.auto-install-peers=true`：`node_modules/@deepseek-ai` 下出现 32 个目录，其中 26 个 `dsh-*` 是 0.2.0-rc.2，另有 `cordis-plugin-*`、`cosmokit`、`schemastery` 的旧版，清单里仍只有 `dsh-pet`。用 204 的后台启动：同样的 8 行 `disabling profile plugin row`（session、agent、agent-default-model、config-editor、session-projection、commands、system-prompt、connection），随后 `startup failed: 2 required plugins did not activate`，与用户日志一致。
    - 所以条件是「装 `dsh-pet` 这类插件时包管理器自动补装了 peer」：绕过插件管理器、自己调用 pnpm 或 npm 的市场插件，或用户在 profile 目录里手动执行安装命令。用户用的是哪个市场插件、它走哪条路径没有确认；`dshmarket` 1.74.0 的代码里在官方桌面上优先走插件管理器的 `installBundle`，也带有自己运行 pnpm 的路径，并把 `auto-install-peers` 当作默认开启（只读了代码，没运行）。
    - 205 的自动移走：在上面复现出的目录上运行 `setAsideOutdatedCopies`（安装包自带版本取自 204 的 `app.asar`），移走 28 个，留下 4 个（`cordis` 4.1.0 与自带版本相同，`dsh-client-ui-primitives`、`dsh-client-ui-slots`、`dsh-invariants` 安装包里没有同名包）。之后 204 的后台正常启动，输出与没装过旧副本的对照目录逐行相同。
    - 没覆盖：两次成功启动都先把 `dsh-pet` 从插件列表里去掉了（不在本机运行第三方插件代码），所以移走旧副本后 `dsh-pet` 自己能否工作没有看；只启动了后台，没有经过桌面外壳和界面；是 macOS，不是 Windows；移走这一步是单独调用函数，不是装 205 的包。
  - [x] 安装结束后也移走一遍：评估后未采用（11-21，负责人同意）。做过一版（本地分支 `fix/set-aside-after-install`，提交 `004826a2`，未推送、未合并）：插件管理器每次运行包管理器结束后调用同样的移走步骤。不采用的原因：它只覆盖插件页和 `dsh plugin` 命令行，而这两条路径的 profile 是 `autoInstallPeers: false`，本来就不会带进旧包；会出问题的路径（市场插件自己调用包管理器、手动安装）它管不到；代价是在所有人都走的安装流程里加一步没有实际运行过的目录移动。启动前的移走已经兜底。
  - 不专门验收（11-21，负责人决定）：这类问题只影响自己装了 `dsh-pet` 这类第三方插件的人，204 上有改名的办法，205 的自动移走随版本发布，不为它单独出包或在 Windows 上做验收。上面各条「没验证」「没覆盖」保持原样。
  - 另见：复现时发现 Mac 上 204 自带的命令行入口 `Contents/Resources/runtime/cli/bin/dsh` 写死了 `MacOS/DeepSeek Harness`，运行报 `No such file or directory`。与本问题无关，已在分支 `fix/cli-launcher-executable` 修复（三个平台），记录在那个分支的待办条目里。
  - [ ] 是否提示用户：204 上装过 `dsh-pet`、`dsh-pet-zoo` 的会中招。词元工坊自带桌宠（`@eduwork/dsh-desktop-pet`，不引这些包），可在教程常见问题里写一句不要另装桌宠插件，以及起不来时的改名办法。
  - [ ] 用这种方式带进旧官方包的插件，自己目录里可能还嵌着一份旧副本（pnpm 的隔离布局），那份不影响启动，但插件本身可能不工作；看到实例再处理。
  - [ ] 这类启动失败后台起不来、发不出错误上报，范围只能靠用户反馈。可考虑由桌面外壳在下次成功启动后补报一条固定字段的记录。
- [x] 自带的命令行入口指错了程序（11-21，随 205，分支 `fix/cli-launcher-executable`）。复现 `dsh-pet` 安装路径时发现：Mac 上 204 的 `Contents/Resources/runtime/cli/bin/dsh` 写死 `MacOS/DeepSeek Harness`，运行报 `No such file or directory`。三个平台都有同类问题：官方树 `apps/desktop/cli/` 的三份脚本，Mac 写 `DeepSeek Harness`，Windows 写 `DeepSeek Harness.exe`，Linux 写死开发身份的 `tokenworks-desktop-dev`（正式身份是 `tokenworks-desktop`）。201 起如此，设置里「安装命令」装的也是这份入口。
  - 已做：`apps/desktop/scripts/prepare-cli.ts` 在学校版构建时按身份写入程序名（Mac 用产品名，Linux 用可执行文件名）；Windows 另用一份 `cli/dsh-tokenworks.cmd`，不写名字，取安装目录里不以 `Uninstall` 开头的那个 exe（中文名写进 .cmd 会按控制台代码页读错）。`prepare-runtime.ts` 传入身份。
  - 跑过：`cli-launcher.spec.ts` 在 Mac 上 5 项通过（含「词元工坊」「词元工坊（开发）」两个名字实际启动）。
  - [ ] 没验证：Windows 的 .cmd 没有在 Windows 上运行过（本机没有），要等检查链在 Windows 上跑这份测试；安装目录里如果还有别的 exe 会选错，装好的包里看一眼。Linux 只核对了生成的文本。没有打包后在真实安装里运行 `dsh`。
- [ ] 负责人自己那台 Mac 的 profile 里没有这些包，那次的原因还没找到，仍按下面几项查。
- [ ] 问清复现条件：出错前是否在插件页改过内置插件配置（子智能体、网页搜索、Agent 循环、终端）；重启应用后能否恢复；能否稳定复现。
- [ ] 本机复现：在插件页改、存内置插件配置后立刻新建会话；另试合盖睡眠一段时间后再新建会话。
- [x] 界面提示太技术化：服务暂不可用时提示「后台服务正在重新加载，请稍后重试」，过几秒仍不可用时给出「重新启动后台服务」。
  - 已做（11-15，随 204）：新建会话遇到 `gateway/service-unavailable` 时，提示改为「后台服务暂时不可用，新会话没有建成。请稍等几秒再试；一直不行可以重新启动应用。」，桌面版带「重新启动」按钮（外壳新增 `relaunch`，走正常退出，有任务在跑时照常先问）。八种语言都补了。其他报错照旧显示原因码。已知：用户在退出确认里点了取消，重启仍挂着，下次退出时会自动重新打开。
- [x] 新建会话失败、发消息失败这类网关错误进错误上报（`gateway/service-unavailable` 带服务名）；Mac 正式版补主进程日志文件，与 Windows 的 `logs` 目录一致。
  - 已做（11-15，随 204）：后台每 5 秒看一次会话控制器，连续两次不在就通知外壳，记进 `campus-diagnostics`（`service-unavailable`，只带缺的服务名，恢复时记 `service-recovered`），错误上报按 `service-unavailable` / `sessionController:agents/sessionQuery` 上报；同时在后台日志写一行。后台输出在三个平台都存到日志目录的 `tokenworks-host.log`（2 MB 换一次，最多两份；不叫 desktop-host.log，那个名字错误上报按 109 的格式读），只在本机，不进上报和诊断包。发消息失败没有接，等有实例再看。

### Windows：侧栏「会话列表没能加载」`gateway/service-unavailable`（11-20 记）

负责人 11-20 转来一张 Windows 截图：侧栏工作区下方显示「会话列表没能加载，对话本身没有丢失。」和原因码 `gateway/service-unavailable`，账号已登录、校园网正常。

已查：
- 这段文字是 204 加的，所以是 0.2.204。原因码由本机后台进程里的网关发出（`packages/api/gateway/src/index.ts`，要调用的服务不在时），不是学校服务器。侧栏列表走 `workspace/follow`，由 `workspaceController` 提供，它依赖 `workspaceRegistry`（工作区登记，`packages/workspace/workspace`），后者又依赖 `storageDomain` 和 `sessionPersistence`。
- 错误上报对上一台机器：0.2.204、Windows 11 预览版（10.0.26300）、x64。11-20 19:29（北京时间）界面进程崩溃一次，19:31–20:06 共 10 次 `service-unavailable / sessionController:workspaceRegistry`，每次都在后台启动后约 5 秒（健康检查的第二次）。后台启动要等所有插件启动完才算就绪，所以不是启动慢，是这个服务每次启动都失败（或它依赖的两个服务之一不在），重启 10 次都一样。
- 0.2.204 共 275 台上报机器，只有这一台有这个原因码；另有一台 11-19 报过一次 `sessionController:attachments/fileUploads`，是另一回事。所以是个例。和 11-19「新用户暂无可用模型」（平台建 Key 超时，上午）没有关系。
- 这种状态下「重试」只是重新加载页面，服务不在就没有用；「重新启动」对这台机器也没用（每次启动都失败）。界面自动重试同理帮不上。
- 启动失败的原因写在用户本机的 `tokenworks-host.log` 里，上报里没有，见下。

- [x] 上报带上启动失败的插件和失败类别（11-20，随 205）：`sessionController:workspaceRegistry:workspace.EPERM` 这样的三段。类别取报错的 `code`，没有就看是不是数据自检（`inconsistent`），再没有用错误类型名；不带报错原文。后台日志同一行也写。
**原因已找到（11-20，用户提供了 `tokenworks-host.log`）**：
- 日志和上报对得上：19:29 那次启动正常，19:30:57 起每次启动都是 `dsh: warning: 7 entries did not activate`，第一条是 `workspace (@deepseek-ai/dsh-workspace): Error: corrupt session log "…\sessions\--C-Users-<用户>-Documents-DeepSeek ~5BFC~5165--\session-…\session.v4.jsonl.zstd": header id … and cwd identify "…\--C-Users-<用户>-Documents-DeepSeek~0020~5BFC~5165--\…"`，其余六个（会话控制器、工作区控制器、归档管理、知识工作室等）都在等 `workspaceRegistry`。
- 也就是：有一个会话存在名为「…DeepSeek 导入」的文件夹下，文件夹名里的空格是字面空格；官方按工作目录算出的文件夹名里空格应写成 `~0020`（`packages/session/session-persistence-jsonl/src/format.ts` 的 `projectKey`，这个规则 7 月以来没变过）。会话存储核对「文件所在位置」和「文件头里的 id、工作目录」不一致，判为损坏并抛错；`list()` 遇到这种错直接整体失败（读不懂的文件头、不支持的版本本来就是跳过的，唯独这一种不是）；工作区登记启动时要列全部会话，于是启动失败。
- 这个文件夹不是官方代码写的（官方的编码不会留字面空格），仓库里的校园插件也没有直接写会话文件夹的。用户侧栏有一项「DS 对话导入工具」，两个仓库里都没有这个名字，日志里还有 `dsh-video-coursemap`、`dsh-course-notes`、`dsh-memory-evolve` 三个不是我们随包的插件。**推断**是这位用户自己装或自己写的导入工具把会话直接写进了 `sessions` 目录、文件夹名编码和官方不一致；没有向用户确认。
- 19:29 的界面崩溃和这件事的先后关系不清楚（可能是导入时崩的），日志里没有更多信息。

- [x] 列会话时跳过位置对不上的那一个（11-20，随 205）：`listArtifacts` 把这种错和读不懂的文件头一样处理，记一行警告（带文件路径，只在本机日志），其余会话照常列出。直接按 id 打开那个会话仍然报错。官方原来的测试是「list 整体拒绝」，改成了「跳过这一个、保留其他」。
- [x] 给这位用户的临时办法（204 上）：退出词元工坊，把 `%APPDATA%\tokenworks-desktop-harness\sessions\` 下那个名字里带字面空格的 `--C-Users-…-Documents-DeepSeek ~5BFC~5165--` 文件夹**移到别处**（不要删），再启动。如果导入工具还会再写，问题会再出现，升到 205 后不受影响。 **已验证（11-20）**：用户照做后侧栏恢复，说明问题只出在这一个会话文件夹上；这是 0.2.204 真实应用上的结果，205 的修复本身还没有在真实应用里验证。移走的文件夹在 204 上不要放回去。
- [ ] 「DS 对话导入工具」的来源（11-20 用户截图）：插件页显示它是 `@local/dsh-deepseek-archive` v0.2.0，`@local/` 表示从本地文件夹安装，不是随包的，也不是官方或 npm 上的，两个仓库里都没有这个名字。没有看过它的代码，所以「是它直接写的会话文件夹」仍是推断。还要问：是用户自己写的还是别人给的；如果在同学之间流传，可能还有别人中招。告诉作者文件夹名要按官方的规则编码（字母、数字、`.`、`_`、`-` 以外的字符写成 `~XXXX`，空格是 `~0020`），或者改用会话存储的接口写入。
- [x] 同一个会话 id 出现在两个项目文件夹下时 `list()` 也是整体失败（`duplicate JSONL session id`），外来程序复制文件夹就能触发（11-20，随 205，负责人要求）：列表里把这个 id 的几份都跳过，记一行警告列出各自的路径，其余会话照常；不替用户挑一份，因为两份内容可能已经不同。按 id 打开仍然报错。这次现场没有遇到这种情况。
- [ ] 界面：服务不在时「重试」没有意义，可以只留「重新启动」并加一句「重启后仍这样请联系我们」；未改。

### Windows：启动时弹「词元工坊 无法使用」，列出一串等服务的插件（11-20 记）

负责人 11-20 转来另一位用户的弹窗照片：「应用无法启动或已意外停止。」「… 错误详情已截短。」下面八行是 `tokenworks-usage`、`tokenworks-failure-report`、`tokenworks-mail-defaults`、`tool-literature` 和四个 `preset-ustc-*`，右列是 `tokenworksBootstrap`、`sessions`、`settings, oidcAccounts`、`tools, fs`、`agentPresets`。诊断报告文件名的时间是 11-20 04:32:56 UTC（北京 12:32）。

已查：
- 弹窗是官方的致命故障对话框（`apps/desktop/src/fatal-recovery.ts`），只显示报错的**最后 8 行**。报错由启动检查生成（`packages/boot/app-boot/src/index.ts` 的 `startupDiagnostic`）：先是「N 个必需插件没有启动」，再是「启动失败的插件」及各自的报错，最后才是「在等服务的插件 / 缺的服务」这张表。照片里看到的正是表的最后 8 行，真正失败的那一环在被截掉的上半部分，完整内容在弹窗写的 `crash-…-host.log` 里。
- 走到这个弹窗的条件：必需的条目（Agent 循环、工具执行、网页服务、连接等）有一个没启动，后台直接退出。上一例（侧栏「会话列表没能加载」）缺的只是工作区登记，不在必需名单里，所以应用照常打开、只是侧栏报错。
- 这次缺的是 `sessions`、`settings`、`fs`、`tools`、`agentPresets` 这些底层服务，几乎全线没起来；上一例里 `sessions`、`fs`、`attachments` 都在。两例都是「本机后台有插件启动失败」，但失败的位置不同，没有证据说是同一个原因。
- 错误上报里没有对上这台机器：0.2.204 至今没有一条 `startup-failed / host/…`；11-20 04:32 UTC 之后有 113 台 20x 机器上报过，都没有这一类。上报由后台里的插件发，后台起不来就发不出，要等下次启动成功才补报，所以「没有」不等于没发生，但至少不是一批人同时出问题。
- 「禁用第三方插件、备份 profile patch 并重启」这个按钮：摘掉用户自己装的插件、把用户的插件配置改动备份后清掉，学校内置的插件保留（`DESKTOP_BUNDLES` 含 `@ustc/tokenworks-desktop`）。用户自装插件盖住内置服务是已知会造成这种大面积起不来的原因（见上面 dsh-memory、旧版官方插件两节），所以这个按钮可能直接有效，但会改用户的配置，先取证再点。

- [ ] 向用户要弹窗里那份 `crash-2026-11-20T04-32-56-667Z-host.log`（点「获取诊断报告」会打开所在文件夹并选中它），以及同目录的 `tokenworks-host.log`；问版本号、是否装过插件或改过插件设置、出问题前是否刚升级。
- [ ] 弹窗文字对师生太技术化（「profile patch」、插件名对服务名的表），且只显示最后 8 行、恰好把原因截掉。要改的话单独提：按钮改成「停用自己安装的插件并重启」之类，正文优先显示失败的插件而不是在等的插件。未改。

### 11-15 线上数据（203 发布约一天半后）

最近 48 小时拉配置的人数：0.2.109 588、0.2.201 208、0.2.108 189、0.2.203 96、0.2.202 70、0.2.106 65、0.2.107 60（无版本号 147）。11-14 以来的错误上报和失败记录只做了计数。

- [x] 201、202 约 280 人没更新上来：201 应用内更新下载失败 `download/other` 48 次、20 台；201 的附件缺失 19 条（202 已修）。11-15 ai-bootstrap 给升级门禁加了 `fromVersion`（`d1af656`），服务器 `config/config.toml` 设 `CLIENT_UPGRADE_GATES_JSON`：`notice`，`fromVersion` 0.2.201、`minVersion` 0.2.203，横幅请他们到下载页手动安装；109 和 203 不提示（已在容器里核对）。备份 `config.toml.bak-20261115`。
  - [ ] 两天后再跑一次各版本人数，看 201、202 是否明显减少；204 发布后门禁不用改。
- [x] 「has no provider」没有归零：11-14 以来 0.2.202 5 次、0.2.201 2 次、0.2.203 2 次。203 的 `syncDefault` 之后仍有，204 打包前查原因。
  - 查明（11-15）：9 次全是主会话、头 1–4 轮，会话里只有 turn/start、inbox、turn/end，7 个人，全是 Windows。底座的 `saveSelection` 在配置编辑器（`configEditor`）还没起来时直接返回、不保存也不报错；我们只在默认模型服务就绪时补一次，配置编辑器晚到时这次补设落空，要等界面再读一次状态才重试。
  - 204 修复：等 `agentDefaultModel` 和 `configEditor` 都在时再补（任一重新加载后再补）；保存后核对，没保存上记警告「默认模型没有保存上」。发布后汇总里看是否归零。
  - 微信通道（11-15 负责人截图）：`dsh-wechat` 的 `AgentStore` 调 `agents.create`/`agents.resume` 时没传 `agentOptions`，不像桌面会话控制器那样跟随 `agentDefaultModel`；没选过模型的会话头一轮必报。204 改为传入按需读取默认模型的 `agentOptions`（`src` 与随包的 `lib` 都改，已登记本地改动）。
- [ ] 0.2.203 Mac 检查更新得到 `check/HTTP_404`（1 台）：发 204 前核对 Mac 更新源（`/tokenworks/desktop` 下 Intel 和 Apple 芯片的文件、跳转表）。
  - 11-15 核对：`mac-arm64/stable-mac.yml` 200、内容为 0.2.203，203 的 zip、blockmap 与 Linux AppImage 302，Windows 清单 200；只出 Apple 芯片包，不存在 Intel 缺文件。404 发生在 11-15 05:13Z，不在 203 发布时段，原因未明（可能是那时更新源或 nginx 在部署）。发 204 时更新源静态文件和跳转表一起部署；再出现时查同时段 nginx 的 404 计数。
- [ ] Linux 应用内更新确实会失败：0.2.202 `install/other` 2 台（Fedora、Proxmox）。204 包上实测 202/203→204。
- [ ] Mac 201/202 `install/other` 5 次：204 的 Mac 安装改进要从 203 起生效，这批人需先到 203（门禁提示已覆盖）。
- [ ] 崩溃 `host/exit/0x40010004`（14 台，多在 109，201/203 也有）是进程被系统结束，基本不是程序崩溃；考虑不计为 crash。
- [ ] 203 上 `renderer/crashed` 2 台（Windows 26300），对应上面「界面进程崩溃」一项。
- 不用处理：`memory-low` 2277 次（≤109 的系统内存紧张）、`background/dns` 256 次（108/109 断网时检查更新）、`sparkle:2001` 38 次（109 Mac 旧更新器，已知）、`profile-write/shutdown` 110 次（≤108 关机误报，201 已修）。

### 0.2.203 发布时存疑、未验证的事项（11-15 记）

已验证（11-15）：Windows、Mac 从 202 应用内更新到 203；Windows 安装目录被占用时的失败说明；Windows 安装包与安装目录的 Defender 扫描。以下各项发布时没有在真机或真实数据上看过，204 前逐项确认。

**更新**

- [ ] Mac 先让 Squirrel 准备好再停后台服务（`stage-mac.ts`、`prepareNativeInstall`）：只在 203→204 时生效，204 发布时在 Mac 上实测，等待应只剩几秒，登录页不再盖上来。超时（10 分钟）和 Squirrel 报错时是否回到可用状态，只有单元测试。
- [ ] Linux 的应用内更新（201→202、202→203）从没实测过。
- [ ] 更新失败原因的新分类（`ERR_*`、`HTTP_xxx`、errno）和启动失败的可读分类：发布一两天后跑服务器汇总，看 `other`、`host/other-*` 是否明显减少。
- [ ] 「has no provider」：203 起默认模型服务一就绪就补设（`syncDefault`），汇总里看 203 上是否归零。

**本地记忆（`@eduwork/dsh-memory`，0.2.203、0.2.204 为 0.2.1，0.2.205 起 0.2.2）**

- [ ] 设置里的记忆页样式与本校设置页规范是否一致（`docs/THIRD_PARTY_PLUGINS.md` §2.2）；不一致的按三项检查处理。
- [ ] 记忆存在官方 JSON 存储（不是插件原版的 SQLite），默认上限 400 条；记忆多、对话多时读写和启动速度有没有变化。
- [ ] 历史对话检索的索引 `session-query-memory.sqlite3` 第一次搜索时才建；对话很多的用户第一次搜索要等多久、索引占多大。
- [ ] 从 0.2.109 导入记忆只用合成数据和本机探针测过（含 WAL、固定状态、坏行），没有用真实的 109 数据目录跑过。已升级到 201、202 的用户，更新到 203 首次启动补导一次，需在一台真机上确认（日志 `tokenworks-import: memories found=…`）。
- [ ] 问 anka：0.2.201 换底座时（`507ba334`）为什么去掉了记忆插件，有没有我们没注意到的原因。

**迁移与导入**

- [ ] 个人技能从 109 导入（`skill-migration.js`）没在真实的 109 数据上跑过；同名、损坏的技能各看一例。
- [ ] 归档状态的一次性补修（已用 201、202 导入过的）只和替身一起测过，用一份带归档对话的真实数据确认。
- [ ] 数据目录是链接时放行（`unsafe-cache`）：当时卡住的那位用户是否确实挪过数据目录、203 上是否恢复，发布后回访。

**界面**

- [ ] 侧栏调到最窄时底栏按钮、个人概览窄窗口一行排布：203 改过（`a347d6d8`、`87b832cd`、`ee29f5f0`），在 203 上各看一次（另见下面「新版本」按钮一节）。

**构建与检查**

- [ ] `tools/Check-Campus.ps1` 只在 Windows 上完整运行。11-14 在 Mac 上改写跑过一遍，Mac 上过不了的是环境差异：浏览器、组件清单探针写死了 Windows 路径；`dsh-oidc` 的许可证检查只豁免了 `sharp` 的 Windows 版；`tools/test/import-legacy-data.test.mjs` 在 Mac 上失败，因为官方会话存储在 POSIX 上留下 `session.lock`，`tools/migration/import-legacy-data.mjs` 按文件数对会话数时把它算了进去（Windows 用命名互斥量，没有这个文件）。评估是否要让检查链能在 Mac 上跑，至少修掉这个计数。
  - 计数已修（11-15）：`tools/migration/import-legacy-data.mjs` 数会话时不算 `session.lock`。锁文件在每个会话自己的目录里，不在 `sessions/` 根下。Mac 上这个测试 14 项全过。其余环境差异（浏览器和组件清单探针写死的 Windows 路径、`sharp` 许可证豁免）没动。
- [ ] 升底座时漏改了 `dsh-oidc` 的 60 个开发依赖版本（只在 Windows 的独立检查里查），以及新插件缺显示名（「关于」页测试）：两次都要等 Windows 标签流水线才暴露。升底座的检查清单补上「全仓搜旧版本号」和「在 Windows 测试构建上先跑一次检查链」。
- [x] 远程访问闸门的测试清单还是 `dsh-0.2.2-rc.2-web.json`：11-29 远程访问插件已删除，不再需要。

**签名机（Windows Runner）**

- [x] 11-14 发现签名机的 Defender 被加了整个 `C:\`、所有 `.exe` 和四个可疑进程的排除，根目录有三个指向已不存在程序的登录任务（来源多半是 2025-01 装的夜神模拟器捆绑软件），机器上还有 Mimikatz 工具包和一个漏洞利用程序（均已隔离、未运行）。已清掉排除项和任务、做完全盘扫描。11-15 负责人决定签名机不重装、不换机，此项不再跟进。
- [ ] 签名机上残留 10-09 测试版（`cn.edu.ustc.tokenworks.alpha`）的安装记录，目录已不在，删除注册表项；它的开发版数据目录随重装清理。
- [ ] 构建目录 `D:\tokenworks-builds` 加了 Defender 排除（tool-fs 的构建输出被误报为 `Trojan:Script/ObfusScript.A!ml`）。发布前从未排除的位置单独扫一次安装包，已写进验收清单；考虑向微软提交误报。

**发布后清理**

- [ ] Mac mini、Linux Runner 上的 `~/tokenworks-releases/0.2.203-*` 旧归档目录。
- [ ] 已合并的分支 `fix/203-update-banner`、`docs/post-201-backlog`。

### 生图模型支持图片编辑（Qwen Image 2.1）

服务端 ai-bootstrap 先上线，客户端随 0.2.204 发布。

**背景。** 平台的 qwen-image-2.1 同时支持生成和编辑，11-14 已用个人 Key 实测网关 `POST /v1/images/edits`，单张原图加文字指令能正常返回编辑后的图。现在只用上了生成，有三处只认生成：

- ai-bootstrap 下发的 `imageModels` 只带 `/v1/images/generations`，在 `.env` 里写 `edit` 会被悄悄丢掉（`app/config.py` 的 `_model_type` 只认 `type`、`sizes`）；
- 客户端 `tokenworks-bootstrap` 只接受生成接口（`lib/bootstrap-config.js`、`lib/image-providers.js`）；
- 媒体插件的运行时注册入口 `normalizeRuntimeImageProvider`（`dsh-media-openai/lib/config.js`）不接受编辑参数。

客户端的编辑工具 `image_edit` 和编辑请求的实现（工作区原图、可选遮罩、另存新图、与生成共用审批）都已经有了，接上配置即可。Qwen Image 仍不进对话模型列表：用户用平时的对话模型提出需求，由模型调用 `image_edit`。

**服务端（ai-bootstrap）**

- [x] `app/config.py` `_model_type`：生图模型可选 `edit`（布尔）和 `editMaxImages`（1–16 的整数，默认 1，只能和 `edit: true` 一起写）。对话模型写这两个字段、或取值非法时拒绝启动。
- [x] `app/config_builder.py`：`edit` 为真时，在 `imageModels` 条目里下发 `editEndpoint: "/v1/images/edits"` 和 `editMaxImages`，不直接下发 `edit`。
- [x] `tests/test_client_models.py`：带 `edit` 的下发 `editEndpoint`，不带的不下发；对话模型带 `edit`、`edit` 非布尔、只写 `editMaxImages`、`editMaxImages` 为 0 或 17，都拒绝启动。
- [x] `.env.example` 和 `config.py` 的字段说明补上 `edit`、`editMaxImages`。
- 服务端代码 11-15 已提交在 ai-bootstrap 本地分支 `feat/image-edit`（`bf1a4aa`），测试 477 项通过；未推送、未部署。编辑接口要求与生成接口同一前缀，客户端按同一基地址发 `/images/edits`。
- [x] 部署（11-15 已上线，ai-bootstrap MR !5）：服务器已改用配置目录，模型配置在 `~/nginx/ai-bootstrap/config/clients/tokenworks.toml`，`[models."qwen-image-2.1"]` 加了 `edit = true`（备份 `tokenworks.toml.bak-20261115`）。`config_check` 通过；改 TOML 后 `up -d` 不会重建容器，要 `docker compose restart ai-bootstrap`。重启后服务读到 `edit: True, editMaxImages: 1`，各版本客户端拉配置都是 200。

**客户端（本仓）**

- [x] `tokenworks-bootstrap/lib/bootstrap-config.js`：`imageModels` 条目接收可选的 `editEndpoint`（只认以 `/images/edits` 结尾、不含 `.`/`..` 的路径）和 `editMaxImages`（1–16）；写坏的字段只丢该字段，不影响生成。
- [x] `tokenworks-bootstrap/lib/image-providers.js`：有 `editEndpoint` 时，注册带上 `edit: true` 和 `editMaxImages`。
- [x] `dsh-media-openai/lib/config.js` `normalizeRuntimeImageProvider`：白名单加入 `edit`、`editMaxImages`，校验规则与配置文件里的 `images.edit` 一致。
- [x] 测试：`bootstrap-config.test.mjs`、`image-providers.test.mjs` 覆盖有编辑、无编辑、字段写坏；媒体插件补一条运行时注册的服务能完成编辑。
- 客户端 11-15 已改：editEndpoint 须与生成端点同一前缀才开改图，写坏的只丢编辑；运行时注册的生图服务带 `edit` 时挂上 `image_edit`。教程「生成和修改图片」一节、`docs/releases/0.2.204.md` 草稿已写。媒体插件的共享集成测试需要打包好的运行时，没跑。
- [x] `docs/releases/0.2.204.md` 写明新功能，教程补一段「让模型改图」的示例。

**验收**

- [ ] 服务端上线后，203 客户端生图照常，没有新报错。
- [ ] 204 正式包：工作区放一张图，说「把这张图的背景换成浅蓝色」。模型调用的是 `image_edit` 而不是 `image_generate`；审批框显示「允许使用所选服务在当前工作区编辑图片」；原图保留，结果另存；改出来的是同一张图的修改版，不是重新生成的另一张。
- [ ] 个人 Key 没有生图授权的用户看不到、也调用不到编辑。
- [ ] 「设置 → 模型」里生图模型的说明仍正常显示。

**待定**

- `editMaxImages` 取值：要确认平台上 qwen-image-2.1 一次最多接受几张原图（用 `-F image=@a.png -F image=@b.png` 测两张），不支持就按 1 张上线。
- 遮罩：要确认平台是否支持 `mask` 参数；不支持就在工具说明里写明，免得模型去传。

11-14 负责人在 202 上让模型「把背景换成蓝色」，模型只能重新生成一张（另一只猫，原图未动），正是缺编辑能力的表现；204 验收时用同样的说法对比。

### 侧栏底部的「新版本」按钮伸出侧栏

- [ ] 11-14 负责人截图（macOS，202，侧栏为常规宽度）：有新版本时，底栏的「新版本」按钮伸出侧栏右边界，盖到对话区上，被截掉一截。0.2.203 已改过一处（`a347d6d8`，`tokenworks-bootstrap/lib/client.js`：账户按钮不再占满宽度、给更新按钮让位），但没在真机上看过。先在 203 上复核：常规宽度和调到最窄时，按钮都在侧栏内、文字完整；仍有问题就在 204 修（按钮能缩成只显示图标，或账户名再让出宽度）。下一个版本出来前要能看到这个按钮，可以用模拟更新的办法，或等 204 的更新源出现时看。
  - 204 加固（11-15）：官方 `DesktopUpdateIndicator` 原来是 `flex: none` 加 `max-content`，侧栏再窄也不收缩。现在可以收窄，文字放不下时用省略号截断，图标保留。测试都过，但没有在真实界面里看过，204 预演包上调到最窄看一次。

### 安装目录被占用时的提示补一种原因

- [x] 11-15 在 203 上实测失败路径（cmd 窗口 `cd` 到安装目录后再静默更新）：弹出「无法替换安装目录。32: 另一个程序正在使用此文件」，说明列了「安全软件正在扫描」「词元工坊还在运行」两种原因，并写明原来的安装没有被改动，错误报告存到 `installer-logs`，行为正确。但这次的实际原因（有窗口停在安装目录里）不在列出的原因中。204 在说明里补一句「或有资源管理器、命令行窗口正打开着安装目录」（`apps/desktop/scripts/installer.nsh` 的目录替换失败文案，改官方树后重新生成补丁）。注意：测试时要用 cmd 的 `cd /d` 占目录，PowerShell 的 `Set-Location` 不改变进程的工作目录，占不住。
  - 已改（11-15，随 204）：`apps/desktop/scripts/tokenworks-identity.mjs` 的 `INSTALLER_DIRECTORY_HINT` 中英文都补上「或有资源管理器、命令行窗口正打开着安装文件夹」，并提示先关掉这些窗口。204 安装包上用 cmd `cd /d` 占住目录再看一次。

### 应用内更新的差异下载（blockmap）

11-15 核实与测算：

- 科大云盘（经 nginx 302）支持单段 Range（206），**多段请求返回 416**。electron-updater 默认一次请求取多段，所以 Mac 之前即使有 blockmap 也每次悄悄退回全量。
- 用云盘上现有的 blockmap 算差异（electron-updater 自己的下载计划）：Windows 201→202、202→203 都只需下约 76 MB（全量 607 MB 的 12%，约 100 段）；Mac 201→202 约 86 MB、202→203 约 134 MB（全量 687 MB 的 13%–20%，约 500 段）。
- Windows 的 exe blockmap 每版都已随构建生成并传到云盘（201–203 都有），只是没进更新源。

已实现（随 0.2.204，204 起的客户端生效；203 及以前的客户端仍全量）：

- Windows（`tokenworks-desktop/lib/software-update-feed.mjs`）：签名清单带安装包的 SHA-512 时打开差异下载，逐段单 Range 请求；新旧 blockmap 取安装包旁边的 `<安装包>.blockmap`（旧版按当前版本号换路径）。下载前删掉 electron-updater 上次下载留下的 `current.blockmap`（没装上的下载会让它对不上已装版本）。拼出的安装包先由 electron-updater 按签名的 SHA-512 校验，不符当场改下整包；之后仍按签名的 SHA-256 校验，再不符就删掉差异基准（`installer.exe`、`current.blockmap`），下次整包。清单的 `sha512` 是可选字段，旧客户端忽略。
- 发布：Windows 构建在 `publish/` 写 `.sha512`（CI 产物），`ci/release-desktop.sh` 取 CI 记录的 SHA-512 签进清单，并把云盘上的 exe blockmap 写进跳转表；缺一项就只发整包并提示。
- Mac：官方补丁（`apps/desktop/scripts/macos-app-update-config.mjs`）在打包进 App 的更新配置里写 `useMultipleRangeRequest: false`。Mac 差异下载还要求本机缓存里有上一次应用内更新下载的 zip。
- 验证：`tools/probes/probe-school-differential.mjs`（加进 `Check-Campus.ps1`）用真实 NsisUpdater 和桌面 HTTP 执行器、一个只认单段 Range 的本地服务器跑通：只下 3% 字节、无多段请求、旧的已存 blockmap 不被采用、缓存安装包不对时按 SHA-512 回退整包。Mac 上用官方锁定的 Electron 跑过；`probe-school-updater.mjs` 仍通过。

待做：

- [x] 在 Windows 上确认安装程序把自己存成了差异基准：11-15 负责人的 Windows（从 201 应用内更新到 203）上，`%LOCALAPPDATA%\tokenworks-desktop-updater\installer.exe` 存在，大小与 SHA-256 都和 203 安装包一致；目录名与 `software-updater.yml` 的 `updaterCacheDirName` 相同。
- [ ] 204→205 时在 Windows、Mac 上各看一次更新日志：`Download block maps`、`To download` 的大小，以及没有 `fallback to full download`。
- [ ] 下载进度：201→203 实测更新时间长且没有进度显示（后台静默下载）。看后台下载时能否在侧栏「新版本」按钮或托盘显示进度。
- [ ] Linux（AppImage）视需要同样处理。

## 0.2.202 发布后（11-14 记）

0.2.201 于 11-13 发布，当天把 109 的迁移清单签成 `remind`，11-14 05:13 因反馈集中改回 `off`。0.2.202 于 11-14 发布，只走新底座的应用内更新和下载页；**109 及更早的用户暂不提示升级，等 20x 稳定后由负责人决定重新打开**，届时把迁移清单指向最新版本。

**0.2.201 的服务器数据（发布约一天）。** 上报机器 97 台（Windows 83、macOS 9、Linux 5）；用户提交失败记录 126 条、85 人。

- `ATTACHMENT_NOT_FOUND` 98 条、68 人：导入旧会话时图片没有进附件库。0.2.202 已修，启动时自动修复已导入的会话。
- `agent … has no provider/model` 20 条、19 人，全部在新会话的头几轮：新数据目录没有默认模型。0.2.202 已修。
- deepseek-flash 超时：流中断 45 台、请求超时 26 台，属平台侧，负责人转平台。
- 启动失败约 22 次、约 8 台 Windows，原因码多是未归类的 `host/other-xxxx`，看不出原因。

**0.2.202 发布时没有真机验证的三项**（预演三个平台通过了完整检查链，负责人决定直接发布、等反馈）：

- [ ] 带图片的旧会话，升级后能续聊。
- [ ] 109 里装过插件的，升级后插件装回来，不兼容的有提示（`workbench-native/lib/plugin-migration.js`，只和替身一起测过，没有和真实的插件管理器跑过）。
- [ ] 断网或不在校园网时登录后发消息，得到原因说明。
- [x] 201 应用内更新到 202：**Windows 上必然失败**，11-14 由用户反馈发现。静默更新时安装程序继承了应用的工作目录（安装目录），它拉起的「正在安装更新」提示窗（`rundll32`）又继承过去，整个安装期间占着安装目录，旧目录改名一直报错误 32，约 70 秒后静默退出。负责人在 `C:\` 下启动 201 再更新成功，确认了原因。0.2.203 修复（`installer/restart-status.h`）。macOS、Linux 仍未验证。 11-15 负责人的 Windows 与 Mac 都从 202 应用内更新到 203 成功。
- [ ] 发布后一两天再跑一次服务器汇总，看上面两类错误在 0.2.202 上是否消失、插件迁移有没有带来新的失败。11-14 发 203 前跑过一次（202 发布约半天）：202 上报机器 9 台（上报只在出错时发生，不代表装机数），失败提交 2 条，附件缺失 0 条；「has no provider」仍有 1 条（Windows，同一会话第 2–5 轮，期间没有任何模型输出）：202 只在取配置失败或界面读状态时预设默认模型，默认模型服务晚于插件就绪时，预设和服务端下发的默认都会落空。0.2.203 起该服务一就绪就补设（`syncDefault`）。201 上附件缺失累计 110 条、75 人；更新下载失败 `download/other` 17 次、7 台，`download/network` 7 次、2 台，看不出具体原因。
- [x] 更新失败的原因上报只认 8 种网络错误，其余都是 `other`：0.2.203 起外壳（`apps/desktop/src/update-journal.ts`）另记 Chromium 与更新器的错误名（`ERR_*`）、HTTP 状态码和几种系统错误码，上报照原样带上。只对 203 起的更新生效。

**待办。**

- [x] 一位用户卡在「正在准备学校登录」并显示「配置未通过校验」（0.2.203 起允许数据目录本身是链接；用户是否确实挪过数据目录仍未确认，发布后回访）：0.2.202 上显示代码 `unsafe-cache`，即数据目录或其下 `tokenworks/configuration-updates` 各层中有符号链接或目录联接（`configuration-updates.js` 的 `noLink`）。用户是否用 `mklink` 或搬家工具挪过数据目录尚未问到。用户自己挪数据目录是正当做法，待负责人决定是否只检查程序自己创建的子目录、放过数据目录本身。
- [x] 启动失败的原因码改成可读的分类（0.2.203：常见英文启动报错归到固定词，SQLite 结果码和更多 errno 直接上报，认不出的指纹带标准错误类型名；发布后看 `host/other-*` 是否减少）：现在未归类的消息只上报一个哈希（`host/other-xxxx`），无法定位。
- [ ] 导入备份不清理：每次导入在 `imports/backup-<id>` 留一份旧会话和附件，有用户占了约 1 GB。加一个确认无误后清理的入口，或导入成功若干天后自动清理。
- [ ] 旧版插件的设置（旧 profile 的 `cordis.patch.yml` 里对应的条目）没有迁移，凭据也没有；评估是否把不含凭据的设置带过来。MCP 服务器同样没有迁移。用户自己加的技能 0.2.203 起迁移（`workbench-native/lib/skill-migration.js`，经技能管理插件的 `importDirectory`，同名不覆盖，只做一次）。
- [ ] Windows 安装到最后一步报「拒绝访问」的原因是推断（安全软件扫描），0.2.202 把等待从约 11 秒加到约 70 秒；再有反馈时请用户说明装了什么安全软件。
- [x] Windows 正式构建把构建机上攒下的旧安装包一起归档和上传（0.2.201、0.2.202 都带了多余文件到云盘，已手动删除）：`ci/build-desktop-release.ps1` 构建前清空 `publish/`，并核对里面只有本次的文件。
- [ ] 合并请求立刻合并并删除源分支时，它的检查流水线会被取消（!42、!43 都没跑完检查）。合并前等流水线结束，或改成合并后在 `dev` 上自动跑一次检查。
- [ ] 验收清单补固定内容：**从上一个正式版应用内更新到待发版本（三个平台，Windows 从快捷方式启动）**；导入一个带图片的旧会话并续聊；从装过用户插件、有归档对话的旧版升级。0.2.201 的验收只覆盖了「导入后能打开、能续聊」。
- [ ] 0.2.203 的三处界面和导入改动没有在真实界面里看过：侧栏调到最窄时底栏的更新按钮、个人概览在窄窗口的一行排布、归档状态的一次性修复（只和替身一起测过）。预演包上各看一次。
- [x] 旧版里直接移除、没有归档的工作区，导入后仍会回来：0.2.203 起，旧清单未列出的顶层会话（没有 `parentSession`）只导入、不挂回侧栏，置顶一并带过来。负责人本机旧数据 62 个会话：列出 37 个全是顶层，未列出的 21 个是子任务、4 个是顶层。已经导入过的用户不回补这一项。
- [ ] 官方的 Windows 安装程序测试（`apps/desktop/scripts/test-windows-installer.mjs`，含提示窗不占启动目录的新用例）不在我们的流水线里，评估加进 `tools/Check-Campus.ps1`。
- [ ] 「正在安装更新」提示窗不显示进度：0.2.203 只在文字里写明大约一两分钟。真正的进度要改提示窗的原生代码（`installer/restart-status.h`，与安装程序跨进程传阶段），需要在 Windows 上编译调试。
- [x] 静默更新失败时没有任何提示：0.2.203 起，更新途中目录检查不过、旧程序没退出、解压失败、替换目录失败都会弹出说明（`scripts/installer.nsh`，更新时不再按静默处理这几处）。NSIS 改动只能在 Windows 构建时编译，预演包上要实测一次失败路径（开着一个占用安装目录的程序再更新）。 11-15 在 203 上实测（cmd 窗口占住安装目录再静默更新）：弹出「无法替换安装目录」与错误 32 的说明，原安装未动；占用解除后再装成功。
- [x] macOS 201 应用内更新到 202：负责人 11-14 实测能成功，但确认安装后应用停掉 Host、登录页盖上来报「学校登录服务未就绪」，持续一两分钟（Squirrel 在后台取包和校验），中途强制退出则更新失败。0.2.203 起登录页在更新安装阶段显示「正在安装更新」（`tokenworks-bootstrap` 的 `useInstallingUpdate`，读外壳的更新状态）。0.2.203 起点「安装并重启」后先让 Squirrel 准备新版本（`apps/desktop/src/updates/electron-updater/stage-mac.ts`，后台服务不停），准备好再停服务、重启；109 用 Sparkle，也是先在后台准备好。要到 0.2.203 再往后更新时才能在真机上验证；Linux 仍未验证。
- [x] 更新失败的记录（`%LOCALAPPDATA%\tokenworks-desktop-updater\installer-logs`）没有进错误上报，服务器上看不到有多少人更新失败。
  - 已做（11-15，随 204）：错误上报读这个目录，按 `install-failed` 上报，原因为 `directory/<Windows 错误码>`（如 `directory/32` 被占用、`directory/5` 拒绝访问）或 `extract/exit-2`、`extract/win-5`、`extract/0xC0000005`。只读文件名和报告开头两处固定行，路径不读；首次开启只补一周内的。手动安装和应用内更新都算。
- [ ] Windows 手动安装最后一步「拒绝访问」（`promote` 阶段错误 5）：探测脚本在 `dsh-desk/notes/install-lock-probe.ps1`（安装时每秒用系统的重启管理器查新解压的文件被谁打开，只读），请遇到过的老师配合跑一次。

## 0.2.201 发布后（11-13 记）

**流水线提速。** 新底座每次从官方源码完整构建。11-14 签名机给 `D:\tokenworks-builds` 加了 Defender 排除之后，标签流水线 Windows 从 52 分钟降到 28 分钟；macOS 14–25 分钟（公证上传随网速变化），Linux 13 分钟（0.2.109 是 Windows 11.6 分钟、Linux 3.5 分钟、macOS 42 分钟）。发版可以接受，代价在调试：检查链只在 Windows 上完整运行，改一处测试就要重打整个包。

- [x] 11-15 按作业日志分段后改了五处（`perf/ci-speed`，见 [CICD.md](official-desktop/CICD.md)「构建耗时」）：macOS 只公证 DMG，再给 App 盖章；Windows 用 `rd /s /q` 删构建目录；校园六个独立包并行构建；打包只跑 `build --scope artifacts`，`build:check` 挪到打包后与学校检查同时跑；Windows 门禁并发改为 2。预计 Windows 约 20 分钟、macOS 15 分钟以内。待：dev 上跑一次三平台签名演练（`BUILD_RELEASE_DESKTOP=1`），核对耗时，确认 macOS 的 App 能用 DMG 的票据盖章（日志里没有 `could not be stapled`）。
- [ ] 把 `tools/Check-Campus.ps1` 拆成单独的快速作业，改测试时不用重新打包。
- [ ] Runner 分工、合并请求检查和 nightly 通道按 [CI-STRATEGY.md](official-desktop/CI-STRATEGY.md) 落地（11-15 定稿，新 Windows 开发机待注册；文末有分步状态）。
- [x] ~~给官方门禁和依赖安装加缓存~~：日志显示依赖安装 Windows 不到 1 分钟、Linux 8 秒，不需要。
- [ ] 检查链在 macOS、Linux 上也能本机跑（这次是临时写的对照脚本；`media-browser.test.mjs` 等只覆盖 Windows 和 Linux，临时目录路径在 macOS 上要用真实路径比较）。

**清理旧底座。** 201 的回退方式是重装 109，所以先保留出 109 紧急修复的能力；201 稳定一到两周后一次清掉。

- [x] （11-22）`.gitlab-ci.yml` 的 `check` 不再引用 `../EduWork`（6 处），去掉旧底座的 `build:windows`、`build:linux`、`build:macos-arm64` 手动作业和 `ci/release-macos-local.sh`；`tools/upstream/refresh-core-receipt.mjs`、`tools/release/sign-content.sh`、`tools/test/distribution-policy-list.test.mjs` 同样改掉对 EduWork 检出的读取。
- [x] （11-22）给 `eduwork-core-027` 打标签留底：`eduwork-core-0.2.109` → `aa05070a`。上一项合并后由负责人在网页上删除该分支（受保护分支）。
- [ ] `tools/release/sign-content.sh` 的签名已改由本仓 `tools/release/sign-content.mjs` 完成（11-27，清单加有效期，用 `tokenworks-desktop` 的协议核对）；机构配置的结构校验仍借用 EduWork 核心的 `dsh-host/user-config.mjs`，改为按新底座 `dsh-oidc` 的 schema 校验后可以不再借用。11-28 起签名时从本仓库按 `core.lock.json` 的提交临时取出这几个文件，已不需要 `../EduWork` 检出。
- [ ] 之后 EduWork 不再是上游：底座跟 DeepSeek 官方桌面，EduWork 的功能按需单独移植到 `edition/plugins/`，登记来源、许可证和测试。包里 `@eduwork/*` 的组件名暂不改（牵涉用户已保存的配置）。

## 11-12 上报与失败记录复核（10-28 至 11-12）

数据为服务器错误上报（`report.jsonl`）和用户提交的失败运行 364 条（0.2.106–0.2.109，Windows 337 条），时间为北京时间。

- **已反馈平台，平台 11-12 确认属平台侧**（[反馈单](https://claude.ai/artifact/Kr7mqX63xYnTs2sN4xHURw)，私有页面）：网关整段断连（11-02 20:54 约 17 条，11-08 16:41–17:24 共 14 条）；glm-5.3-flash、qwen3.8-flash-next 实例不可用与推理引擎报错（11-05、11-06、11-11）；超时 135 条（流空闲 81、等不到响应 54），77 条在 17:00–00:59；unlimited-ocr 不接受工具调用；deepseek-v4-flash 11-11 返回 404；qwen3.8-flash-next 响应截断与空响应。按 Key 限流的具体数值和 deepseek-flash 工具参数能否流式输出，等平台答复。
- **更正**：失败记录里两条 `acp-proxy failure` 与平台无关。11-03 那条用户把模型来源切到了 DeepSeek 官方接口，11-04 那条是用户网络里的代理连不上学校网关。
- **推理档位（已解决）**：glm-5.3-flash 仍有 10 次本地保存的 medium／xhigh 不被接受（多在 0.2.108）。档位由 ai-bootstrap 下发，在服务端调整，客户端不做换档；11-12 负责人确认服务端下发的模型配置（档位与模型列表，含 deepseek-v4-flash 的 404）已处理好。
- **201 已改**（本仓 `7c43075f`，`feat/201-release-identity`）：
  - 错误上报改读新底座的记录。桌面补丁在 Electron 日志目录写 `campus-diagnostics/`（启动开始、就绪与用时、失败，GPU 进程退出，页面无响应，页面内存 1.5/2/3 GB；不再记 `memory-low`）；上报模块读这份和已有的 `campus-updates/`，版本取外壳的产品标识。原先在 macOS 上找错日志目录、版本报 `unknown`。
  - `gateway-failures.js`（正式版与 201 共用）：网关报图片超过模型上限时转成 `IMAGE_OFFLOAD_REQUIRED`，由 compaction-image-offload 移出最旧的图后重试；模型平台超时在进程内计数，记 `llm-timeout`（流空闲）和 `llm-request-timeout`（等不到响应）。原先的日志标记从未写出：学校路由没传回调，失败也是以 finish 消息送达而不是抛出，所以上报里 `llm-timeout` 一直是 0。
  - 11-12 负责人决定撤掉学校路线的重试设置（只重试 1 次、先等 5 秒，0.2.103 起），改用 DSH 默认：最多 5 次，0.5 秒起逐次加倍、最长 10 秒，空响应、限流、5xx、超时、断连都会重试。正式版与 201 共用这份插件。上线后看超时与限流是否增多。
  - 本机测试包 `0.2.201-test.20261112.0.2` 验证：记录写入、读取、服务器收到，对话正常。
  - ai-bootstrap `9788539`：`error_report.py` 默认不计内部测试包（版本含 `-test.` 或 `-dev.`），`--include-internal` 才算。
- **待办**：
  - 201 上线后用 `error_report.py` 确认 `llm-timeout`、`llm-request-timeout` 和新底座的启动、GPU、内存、更新上报都有数据。
  - Windows 启动慢：超过 60 秒 926 台，启动途中被关掉（`profile-write/shutdown`）1133 台，0.2.109 仍有 227 台超过 60 秒。201 要实测 Windows 冷启动用时。201 的上报已按阶段记时（Electron 就绪、准备版本与登录环境、Host 启动、打开工作区），慢启动的原因码带最慢的阶段，如 `60s/host`，上线后直接看慢在哪一段。
  - 关机时误报崩溃（`host/external`、`host/exit` 的 `0x40010004`，约 237 台，0.2.109 仍有）：201 已在桌面补丁补上（`campus-session-end.ts`，见下），待 Windows 真机验收：开着应用直接关机，再开机后日志目录没有新的 `crash-*-host.log`，上报里也没有这次崩溃；任务管理器结束 Host 仍出崩溃报告。
  - Mac 后台更新下载失败 `sparkle:2001`（11-08 至 11-12 每天都有）：11-09 以来仍有 22 台 Mac 停在 0.2.108 及以下，升不到 109 就看不到迁移通知。从 109 迁到 201 是打开下载页手动装，不经过 Sparkle。更新包经 `id.ustc.edu.cn` 跳转到科大云盘，校内请求正常；要拿受影响 Mac 的 Sparkle 原始报错，并核对校外能否下载。停在旧版的用户靠 ai-bootstrap 版本门的横幅和下载链接兜底。
  - 「学校模型配置尚未获取」27 条、24 人：原提示看不出原因。已改（`gateway-route.js` 的 `notReadyMessage`，正式版与 201 共用）：按取配置的状态提示未登录、正在获取、取不到（附状态码或错误码）、不在开放范围、平台开户中或 Key 停用，失败记录里随之能看到原因。
  - Linux GPU 起不来（`gpu-gone launch-failed/1002`，9 台，WSL 与虚拟机）：201 已改，Linux 虚拟机、WSL、没有 GPU 渲染设备时启动即关掉硬件加速（`TOKENWORKS_GPU=1` 保留），上报记 `gpu-disabled`（wsl／vm／no-render-node）。待在一台 Linux 虚拟机或 WSL 上实测。
  - Linux 深色模式中途变浅（11-16 用户报告：其他软件都是深色，词元工坊突然变浅色）：外观「跟随系统」时页面按 `prefers-color-scheme` 取深浅，即 Electron 的 `nativeTheme`。Electron 44 内的 Chromium 152 有两处写这个值：DarkModeManagerLinux 按设置门户的 `color-scheme` 写；NativeTheme 在 GTK 主题名、prefer-dark、光标闪烁、叠加滚动条设置变化时按 GTK 主题窗口底色重算（OsSettingsProviderGtk），不看门户。GTK 主题本身是浅色时，任何一次这类通知都会把应用改成浅色，而门户管理器只在门户值再变时才写，于是一直浅到重启。上游问题，不在校内插件。已在桌面补丁加 `campus-linux-theme.ts`：「跟随系统」时用 `gdbus`／`dbus-send` 读门户，把 `themeSource` 定为 `dark`／`light`，每次 `updated` 后重读。待在 Linux 真机验收；向报告人要：发行版与桌面（`echo $XDG_CURRENT_DESKTOP $XDG_SESSION_TYPE`）、`gsettings get org.gnome.desktop.interface color-scheme`、`gsettings get org.gnome.desktop.interface gtk-theme`、门户值（`gdbus call --session --dest org.freedesktop.portal.Desktop --object-path /org/freedesktop/portal/desktop --method org.freedesktop.portal.Settings.ReadOne org.freedesktop.appearance color-scheme`）、应用「设置 → 通用 → 外观」的选项、变浅前是否改过字体／图标／主题或锁屏。Chromium 正把门户并入 OsSettingsProviderGtk（crbug.com/536445418），升级 Electron 时复查能否去掉这段。
  - 工作目录不存在、局域网路径 `realpath` 失败、磁盘满时，报错原文直接显示给用户（新底座 `working-directory` 同样），改成可读说明。
  - 关机误报复核结论：201 底座的 `reportFatal` 只看 `shuttingDown`。Windows 关机时 Host 先被系统结束、窗口还没收到 `session-end`，会写崩溃报告并弹恢复框；`before-quit` 之后的失败虽不弹框，也照样写崩溃报告，下次启动被上报。桌面补丁的 `campus-session-end.ts` 搬入 EduWork 的做法：Host 以 `0x40010004`、`0xC000013A` 退出时先等 5 秒，期间收到 `session-end`、`query-session-end`（60 秒内有效）或 macOS／Linux 的关机信号就只记一行日志，不写崩溃报告、不弹框；会话结束期间的任何失败都不报。
- **不是我们的问题**：qwen-image-2.1 被当作对话模型调用的 5 条，模型来源是用户自己添加的 `ustc`、`ustcm`，不是学校路线 `ustc-llm`。

## 0.2.108：合并公版 0.4.10 与 DSH rc.5（11-02 起，本地分支）

核心本地分支 `merge/ecnu-0.4.10`（未推送）合并 ECNU main `6051bdeb`（公版 0.4.10，DSH 0.2.1-rc.5），本仓 `core.lock.json` 已指向它。DSH rc.5 于 10-30 发布，负责人 11-02 决定不等两周，与各插件、Electron 一起直接升级，以 dev 包验收为准。

- **冲突处理**：保留我们的启动流程（BootPage 提前显示、启动阶段、静默更新、退出处理）与 Linux 文档；采用上游的「应用隐藏时不弹窗」（#247）、启动完成后才探测教程菜单、许可证字段。Windows 健康标记改用上游的有限重试（#249，约 0.5 秒，更新器每 200ms 读一次），保留我们的「事务目录已删就跳过」与 `phase` 字段。
- **许可证**：上游改为木兰 PSL v2，历史代码仍为 MIT（`LICENSING.md`）。`generic.json` 新增的 `licenses/EduWork/` 四个文件随 `coreBase` 并入我们的产品；dev 包里核对安装目录确有两份许可证。
- **rc.5 依赖锁**：上游 rc.5 的锁退回未修复版本（`npm audit` 223 项），我们的锁定已按 rc.3 审过的条目搬到 `candidate-v0.2.1-rc.5/`，两份锁审计为 0（见 EduWork `docs/backports/DEPENDENCY-ADVISORIES.md`）。`http-cache-semantics` 覆盖退役。Electron 升到 44.10.1（`npm audit` 报 44.0.0–44.9.0 有高危公告）。
- **运行时补丁**：五个 DSH 补丁的目标文件在 rc.5 中逐字节相同，只改版本；桌宠显示比例补丁改到 dsh-desktop-pet 0.1.2（上游只加了朝向，锚点未变）；`office-native-apps-v1` 退役（artifact-services 0.3.2 已收录同一段说明，#259）。我们修 #36 用的是糯籽皮肤第 2 行，与上游朝向默认值（朝左）兼容。
- **新插件暂不随包**：`@eduwork/dsh-decision`、`@eduwork/dsh-side-chat` 加入 `excludedOptionalBundles`，按[引入流程](THIRD_PARTY_PLUGINS.md)做完安全审计、界面一致性、本校预配置三项检查后再决定。
- **测试**：Electron 外壳 356 项、scripts 81 项、dsh-host 203 项通过；根目录 6 项与 Go 两项失败在合并前同样失败（本机环境）。
- **社区插件已升级**（负责人 11-02 决定不等两周）：archive-manager 1.1.22、auto-continue 0.17.1、`/btw` 1.3.1，审核记录在 EduWork `third_party/<插件>/NOTICE.md`；两个补丁（归档设置页链接、auto-continue 同源）锚点未变。
  - `/btw` 1.3.0 新增「放行工具」白名单（默认空，与 1.1.1 一样严）。填了工具名后，旁问子代理可调用这些工具（仍走主机审批）；若用户同时开自动批准，上下文里的提示注入可能借旁问执行命令。负责人 11-03 决定锁死：核心运行时补丁 `btw-tools-locked-v1` 让服务端恒读空列表、设置卡不显示该项（自定义提示词保留）。
  - 微信 0.15.0 三方合并（`0.15.0-dev.20261102.1`）：新增 `/fork`；`/history` 改为按轮次（`/history all` 含义改变、`/history 10` 要写成 `/history list 10`），发版说明要写。保留连接校验与网络重试、校园网提示（提示改为以上游那句开头）。pan17/dsh-wechat#16（重试）与上游 0.15.0 的网络报错改动有重叠，需要 rebase 或关闭。
- **登录时打不开浏览器**（11-02，Windows 用户报「The sign-in browser could not be opened」，服务器正常）：原先浏览器打不开就结束登录，三层调用都吞掉了原因。核心 `3325dc68` 改为保留登录、交回登录链接（构建时补丁 `oidc-browser-fallback-v1`，dsh-oidc 源码同改，可提给上游），主进程把失败原因和超过 5 秒的打开写进 `desktop-host.log`（不含链接）；本仓登录页显示中文说明、登录链接和「复制登录链接」按钮，复制后在浏览器打开即可完成登录。dev 包验收：Windows 上临时把 HTTP/HTTPS 默认应用设成不存在的程序或用火绒拦截，确认出现复制链接、复制后能登录、日志有原因。
- **更新器 MR !19 已并入**（11-03，anka）：旧版（≤0.2.103）更新器升级时，新版写入启动进度就被当成成功、清掉回滚备份；改为只认内容为 `ok` 的健康标记。
- **生图模型（imageModels）**（11-03 起）：ai-bootstrap 对授权了生图的个人 Key 下发 `imageModels`。核心 media-openai 新增运行时服务 `mediaImageProviders`（`69edfdc7`），bootstrap 插件按每次拉到的配置注册或撤下（`lib/image-providers.js`），走核心原有的 `image_generate` 工具、审批与保存。无专门的生图面板：用户在对话里提出，Agent 调用。11-03 dev 包已能列出并调用 Qwen Image（先前缺 `runtimeImages` 时工具没装上，核心 `9dd8ba7d` 修复）。生图模型另在「设置 → 模型」只读列出、模型菜单底部一行说明（核心 `2d51e14b` 的菜单底部钩子）。同时修复「设置 → 模型」看不到学校模型：已发布的 dsh-oidc 机构卡片没有模型详情接口，tokenworks-models 改挂 `settings.models.footer`。
- **11-03 上报与失败记录复核**（0.2.107，11-02 起）：①失败记录里 glm-5.3-flash 15 条 400 都是 `reasoning_effort` 只接受 low/high/max，下发的却是 low/medium/high/xhigh、默认 medium，服务端配置改为三档、默认 high，本仓模型说明同步；②qwen3.8-flash-next 图片超过 10 张，网关措辞是 `carries N image items, above this model's limit of M`，核心 `native-image-limit.mjs` 原先只认 LiteLLM 的 `supports at most`，已补（核心 `b881c724`）；③ExceededBudget 的 422 原文前补中文说明；④qwen-image-2.1 被当对话模型调用 2 条（当时还在 inferenceModels 里）；⑤11-02 20:54–21:05（北京时间）网关集中断连约 15 条，平台侧；⑥上报 `update-failed` 166 台中 124 台是 `background/dns`，改为同一原因累计 3 次才报；⑦崩溃新出现 `main/ENOENT` 9 台，上报看不出是哪个文件，有用户反馈时要 `desktop-host.log`；启动失败 `profile-write/other-bcf69d` 2 台反复 9 次，观察；⑧`memory-low` 仍约每台 7.6 次，8GB 机器常驻低内存，优先级低。ai-bootstrap `failure_report.py` 列表模式对用户目录打码（`6da9ee8`）。
- **发布说明草稿**：[0.2.108](releases/0.2.108.md)，验收清单以其中「验证范围」为准；验收后再改 `VERSION`、README 与发布页。
- **dev 包验收**：微信 `/fork list`、`/fork switch`、`/history show`，扫码时断网的提示；`/btw` 白名单为空时旁问执行命令被拒；归档管理器的收藏星标开关；启动（BootPage、macOS 启动时隐藏应用）、Windows 在线更新从 0.2.107 升级、退出过程中再打开；教程菜单；桌宠（糯籽、小妮可的拖动与探头方向、大小）；Office 技能不启动桌面 Word；四个社区插件在 rc.5 上的 NOTICE 检查点；MCP 远程服务器；「关于」里的许可证。

## 0.2.107 发布后（11-02）

0.2.107 于 11-02 发布（发布页、三平台更新源与固定下载入口已核对），#36、#38 已关闭。内容与验收清单见 [0.2.107 发布说明](releases/0.2.107.md)。

- **Windows 自带 Python 文件缺失导致无法启动**（11-03 用户报）：启动提示页只显示 `ENOENT: no such file or directory, realpath '…\resources\product\r\v\Scripts\python.exe'`。安装包里有这个文件，是单台电脑上丢了，多半是安全软件把 venv 启动器当可疑程序隔离或删除，少数可能是更新中断。处理：查火绒隔离区、安全日志或 Windows 安全中心保护历史，恢复并把 `%LOCALAPPDATA%\Programs\TokenWorks` 加信任，再覆盖安装最新版。原因待用户确认（`update-trace.jsonl` 最后一次更新是否成功）。改进两项：
  - 提示页对自带 Python 缺失给中文说明（可能被安全软件隔离，建议恢复并覆盖安装），沿用 `dsh-electron/src/startup-failure.mjs` 对更新组件缺失的写法。
  - 自带 Python 只供 Office、媒体等功能使用（`dsh-host/native-resources.mjs` 的 `prepareNativeResources` 目前缺任一文件就抛错），缺失时不阻止启动，只停用这些功能并在界面提示。

- 11-04 前后用 `error_report --version 0.2.107` 看新上报：`crash/main` 等崩溃这一版起带错误码或指纹，Mac 更新失败带错误域与代码（见下方 10-31 上报一条）。
- **网站没有自动同步**（已处理）：0.2.107 的网页改动推送 7 小时后网站仍是 0.2.106。原因是 nginx 主机的 crontab 里没有网站同步那一行（只有更新源的 `sync-updates.sh`），11-02 已补回并把输出写入 `~/nginx/logs/tokenworks-site-sync.log`。下次发版后核对网站版本号确认自动同步生效，之后删掉这条。
- **Windows 签名换新 YubiKey，已完成**（11-03）：已换用签名不要 PIN、不要触摸的 YubiKey，常插在办公机上，`ci/codesign.ps1` 去掉了响铃弹窗，标签构建无人值守签名（[代码签名](ops/CODESIGN-RUNNER.md)）。已核对：83 槽（RETIRED2）PIN、触摸均为 NEVER，证书指纹 `4211CA3B…`（DigiCert Trusted G4 Code Signing RSA4096 SHA384 2021 CA1，有效期至 2027-05-07）；密钥在钥匙内生成（Origin GENERATED）；9C 槽仍为 ALWAYS。signtool 直接签时 Windows 每次都弹 PIN（流水线 8633、8634），改为 signtool /dg + `ci/yubikey-sign.py` 直接让 YubiKey 签 + signtool /di。11-03 流水线 8639 验证通过：无人操作，签名加时间戳与校验共 2.5 秒，签名内含签名证书 `4211CA3B…` 与 DigiCert G4 中间证书，verify 作业确认签名有效、带时间戳。下一次正式发版看一下整包签名耗时。以下是 11-01 的失败记录：新证书（指纹 `2C4DFC2A…`，DigiCert G4，有效期至 2027-05-06）的密钥在 9C 槽，生成时定为 PIN ALWAYS、Touch ALWAYS，每签一个文件都要 PIN 和触摸，批量签名报 `0x8010006a`（卡被重置）；PUK 已锁，PIN 再错 3 次就永久锁死。0.2.107 改回旧证书（`80DEE292…`，至 2027-05-07，一次 PIN、不用触摸）签名。旧证书到期前要换证书：让 DigiCert 重新签发，密钥按 `--pin-policy ONCE --touch-policy CACHED` 生成；或在 Mac 上用 osslsigncode + PKCS#11（PIN 可自动，触摸仍每个文件一次）。换证书后 SmartScreen 信誉从零开始，先用 `codesign:test:*` 试，并改 `ci/codesign.ps1` 弹窗里「当前证书不需要触摸」的说明与 [代码签名](ops/CODESIGN-RUNNER.md)（现写 9A 槽、P-384）。
- **mini 公证又失败一次**（11-01，第二次）：`build:macos-arm64` 报 `No Keychain password item found`，负责人在 mini 上解锁登录钥匙串后重试通过；排查步骤已在 [Mac Runner](ops/MAC-RUNNER.md#签名与公证)。钥匙串已设 `no-timeout` 仍被锁的原因未查明，下次出现时先按其中「Runner 所在会话」那条核对，记录锁定时间（是否在重启或远程登录之后）。同日另一次失败是 Apple 时间戳服务暂时不可用，重试即过。
- 10-31 Windows、Linux Runner 已升到 Go 1.26.10；Linux 包构建通过后删除 `/opt/tokenworks-tools/go-1.26.6`。
- 新增两项运行时补丁（`plugin-install-hoisted-dsh-v1`、`office-native-apps-v1`），升级 DSH 或 artifact-services 时按 EduWork `docs/backports/README.md` 复查。
- 10-31 上报（0.2.106，10-29 起）：
  - 关机时段的崩溃高峰已消失：`host/external/0x40010004` 从 0.2.105 的 46 台降到 7 台，20–23 点占比从 27% 降到 12%。
  - `crash/main` 从 5 台升到 38 台。11-01 起 main、renderer 等没有退出说明的崩溃取 error 段第一行，上报错误码或指纹（格式见 DSH `apps/desktop/src/crash-report.ts`）；0.2.107 正式版上报后再看具体原因。
  - `startup-failed/content-commit/ENOENT`（0.2.106 17 次）已查明：退出过程中重新打开时 `app.relaunch()` 沿用了更新器的 `--update-health-file`，事务目录已被更新器删掉，写健康文件报 ENOENT。核心 `edc64962` 改用 `desktopRelaunchOptions`，并在目录不存在时跳过；上游 ECNU/EduWork#244 有同样写法，已在该 PR 补同一修复。
  - Mac 后台更新失败已对上：`other-d598fb` 是中文系统的 Sparkle 报错（只剩 `SUSparkleErrorDomain`），`other-10fad4` 是英文系统「取更新信息失败，底层下载出错」。11-01 起原因码取错误域与代码（如 `sparkle:2001`、`url:-1009`）；纯中文报错改记 `other-zh`，另补了几个中文固定词。
- 首次登录 10-24 起 2002 人：78% 一次成功、95% 最终成功、112 人放弃。准入拒绝 `claim-value:20` 是 `zxztdm` = 20（离校），按政策不放开；「未注册」与缺 `organization_code` 需平台补注册。
- 小妮可图集每帧 96×104，桌宠按 128 DIP 高显示，Retina 屏上放大约 2.5 倍，所以发糊。11-01 起形象可声明显示比例（核心 `a6fc8c7a`，运行时补丁 `pet-skin-scale-v1`），小妮可设 `scale: 0.5`，默认按一半大小显示。作者若提供 192×208 的图集（同糯籽），可去掉 `scale` 恢复全尺寸。`scale` 适合提给上游 dsh-desktop-pet。

## 0.2.106 dev 包反馈（10-28）

`0.2.105-dev.20261028.1`（核心 `257e49d3`）Mac 试用后的问题。10-28 已全部改完（核心 `a773ae0a`），待下一个 dev 包验收；第 3 项要确认学校 ID Token 带 `email`，第 8 项的 npm 包（邮件、文献、记忆、知识工坊、产物服务）由上游发布，元信息改不了：

1. 斜杠命令列表里的 `rewind-plugin` 是 dsh-rewind 按钮调用的内部命令，对用户藏起来。
2. dev 包要按下一个计划版本号打（如 `0.2.106-dev.<日期>.<n>`）。按已发布的 `0.2.105` 打的 dev 包会提示更新到线上 0.2.105。
3. 邮件助手按学校邮箱预填：服务器 `mail.ustc.edu.cn`，IMAP 993、SMTP 465（均 SSL/TLS），账号用 OIDC 返回的邮箱（教工 `@ustc.edu.cn`、学生 `@mail.ustc.edu.cn`），用户只填客户端专用密码；界面附专用密码的生成步骤（mail.ustc.edu.cn →「设置 → 安全设置 → 客户端专用密码 → 生成专用密码」，16 位，只在生成时可见）。
4. 设置 → 通用：只保留我们的四个配色，隐藏 EduWork 的蓝、红两套。
5. 设置 → 模型配置：右上角「打开配置文件」按钮能否隐藏。
6. 学校／企业服务：「查看示例」提示「未能打开配置文件或示例目录」。
7. 学校／企业服务详情面板：右上角关闭按钮风格不对；Provider ID、模型目录、默认上下文、默认最大输出都显示「未声明」或空，模型能力显示「尚未同步模型目录」。
8. 设置 → 内置插件：元信息不足，尤其是我们自己的插件，逐个补说明、作者、主页等。

## 0.2.106 dev 包第二轮反馈（10-28）

`0.2.106-dev.20261028.1` 验收：通用设置只剩四套配色、斜杠菜单不再列 `rewind-plugin` 已通过；邮箱预填、学校服务详情、插件中文名称已重做（核心 `14cce07a`），待下一个 dev 包复验。以下逐项修改：

1. 〔已改，待 dev 包验收：TokenWorks `d94db5b0`；10-28 插件审计发现此页一直被上游页遮住（`priority` 应为负数）、设置导航还会出现两个同名入口，已改 `priority: -1` 并由核心按 id 去重导航〕设置 → 邮件助手整页重写：保存按钮没有深浅色适配。页面主体只留「你的邮箱」（从登录信息取，教工 `@ustc.edu.cn`、学生 `@mail.ustc.edu.cn`）、输入客户端专用密码、现有的专用密码生成步骤；服务器等其余设置收进「高级选项」，保留开放给 Agent 的读信、发信权限开关。风格与其他设置页一致。
2. 〔已改，待 dev 包验收〕设置 → 归档会话：移除 GitHub 地址和「问题反馈」。
3. 设置 → 个性化用的控件和通用设置不一样。全面检查各设置页控件（开关、下拉、按钮、输入框、字体字号）的一致性，并定下规则：以后每个引入的插件都要检查字体、字号与 UI/UX 是否一致。规则已写进 [THIRD_PARTY_PLUGINS.md](THIRD_PARTY_PLUGINS.md) 第 2.1、2.2 节（安全审计、UI/UX 一致性、本校简化三项，对所有内置插件生效）；已内置插件的逐个检查交给其他模型，按 [audits/PLUGIN-REVIEW-BRIEF.md](audits/PLUGIN-REVIEW-BRIEF.md) 执行。
4. 〔已改，待 dev 包验收〕通用设置 → 桌面通知：勾选任一选项，其他选项会跟着移动（布局跳动）。

## 0.2.104–0.2.106 合并与升级记录（其中的验收项未清）

- 已合并上游 ECNU EduWork main 与 DSH 0.2.1-rc.3（2026-10-24，核心 `eduwork-core-027`）：包括 #147 Windows 安装程序改版、#201/#202 审批提示跟随界面语言、#211 增量清理后白屏、#213 菜单与窗口、#215 启动页 Logo。我们的运行时补丁、MCP/pnpm/fflate/Electron/mail/btw 锁定已搬到 rc.3 并逐项核对。
  - 两周规则：DSH rc.3 于 10-23 发布。负责人 10-24 决定 0.2.104 不等到 11-06，直接带 rc.3 发布，以 dev 包验收为准。
  - 远程访问插件 #192、#205–#207 已随合并进入核心代码，但不在预装列表、没有签名配置就不会启用；仍按计划单独作为 0.2.105 主题评估安全与部署。
  - 10-24 供应链核查：自研插件 tarball 与锁定源码逐文件一致，literature、wechat、dsh-mermaid 重新构建后与随包产物一致。`/btw` 由 1.0.0 升到 1.0.5（核心 `96bbf84d`）：1.0.5 正式支持 rc.3，v1.0.5 重新构建与 npm 包逐字节一致，作者兼容测试在 rc.3 上 133 项通过；复查记录见 EduWork `third_party/dsh-btw/NOTICE.md`。
  - **10-28 上游复查**：EduWork main 比核心多 9 个提交（至 `f69c8158`），依赖只改 `dsh-remote-access` 0.1.1→0.1.2（词元工坊停用）；#233「应用 → 使用教程」入口合并时与核心同功能补丁二选一，#209 动 `native-desktop.mjs` 须保住 `8a9cd087` 的会话结束处理。DSH 0.2.1-rc.4（10-26）比 rc.3 只多 ACP/MCP 诊断不写 stdout 与提示框小修，等 EduWork 适配后随合并带入；0.2.2-alpha.2 不跟。插件：`/btw` 1.1.0→1.1.1 只加图标（`lib/` 逐字节相同，provenance 指向 `26756217`），未满两周，按负责人决定提前锁定（核心 `20ea7ac3`）；wechat 0.14.0、literature、dsh-mermaid 0.5.0、mermaid 12.2.0、nuozi-pet、dsh-mail 0.2.3 均无新版。pan17/dsh-wechat#16 仍未合并。
  - 邮件插件的依赖漏洞未修：npm 上的 `@eduwork/dsh-mail` 0.2.1（0.2.2 也一样）把 nodemailer 9.1.1／10.0.1 和 mailparser 3.9.23 打进了 `lib/index.js`，受 GHSA-v53p-9fqp-m79j、GHSA-prgh-xp8r-p3m5（收信触发的 DoS，高危）及多项地址解析问题影响（需 nodemailer ≥10.1.4）。核心 `801908c3` 在 source-probe 里锁的 nodemailer 10.0.15、mailparser 3.9.35 没有包引用，对随包代码不起作用。词元工坊默认停用邮件插件（`dsh-mail-assistant` disabled），影响限于手动启用并配置收信的用户。需向 ECNU 反馈：升级 `packages/dsh-mail` 的 nodemailer 与 mailparser 后重新发布，再锁定新版本并删掉 source-probe 里无效的两项锁定。
    - **10-25 上游已修**：ECNU `6a8b483`（#223）发布 `@eduwork/dsh-mail` 0.2.3（npm 10-25 03:15Z），内嵌 nodemailer 10.2.1、mailparser 3.12.4，并新增随包依赖清单与 tarball 哈希核对。上游 main 的 rc.3 锁定仍是 0.2.2。**0.2.105 待办**：把 `third_party/dsh/candidate-v0.2.1-rc.3/mail.json` 与 source-probe 锁到 0.2.3（上游若先更新锁定就随合并带入），删掉无效的 nodemailer/mailparser 两项，发布说明里撤掉这条已知问题。
    - **10-26 已合并**：核心 `eduwork-core-027` `92b297a2` 合并上游 main（公版 0.4.9），mail.json 锁 0.2.3，source-probe 里 nodemailer/mailparser 两项已随上游删除；`/btw` 的锁定保留。0.2.105 发布说明已撤掉该已知问题。
    - **0.2.105 开放邮件助手**（10-26）：去掉 `distribution.json` 里关闭 `dsh-mail-assistant` 的补丁，教程新增「12 邮件助手」（授权码、手动配置服务器、确认框不显示正文、开发信时不建议用完全访问）。读信、发信开关仍默认关闭。10-26 审计 `@eduwork/dsh-mail` 0.2.3（npm 包哈希与 mail.json 一致，源码与 `6a8b483` 相同）：IMAP 只读打开、TLS 校验证书、授权码只进凭据存储、邮件内容按不可信数据包裹、附件写入有符号链接复查、报错不外泄原文，未见高危。待处理：①**中**：发信确认卡 `presentCall` 只列收件人、主题、附件，不含正文，被邮件里的提示注入诱导时，用户批准时看不到正文里夹带的内容；②**中**：完全访问下 `mail_send` 不再确认，与读不可信邮件同时开启时存在无确认外发路径；③（原列为低，实测后升级）只有 HTML 的邮件走 `stripHtml`，其中块标签和通用标签两个正则在大量未闭合标签时是平方级、同步执行：640 KB 约 4.2 秒，25 MB 上限推算超过一小时，Host 卡死。10-26 已修，随 0.2.105：核心 `d0cdee0d` 在装配时给 `@eduwork/dsh-mail` 0.2.3 的 `lib/mail-client-B2Ts6jxs.js` 打补丁（`mail-html-strip-linear-v1`），换成结果相同的线性实现。这是对「已发布插件字节不变」的唯一例外：只放行这一个文件，且必须从审查过的哈希变成记录的哈希。见 EduWork `docs/backports/MAIL-HTML-LINEAR.md`。④ 发信附件路径越界：核实后不成立，`dsh-fs-local` 的 `resolve` 取真实路径，工作区内指向外部的符号链接会被拒绝。①② 10-26 已修，随 0.2.105：没有改上游 npm 包（装配要求已发布插件字节不变），新增 Host 端插件 `edition/plugins/tokenworks-mail-guard`，以 prepend 注册 `tools/pre-execute`，先取邮件助手的判断，拒绝或取消照旧，其余一律改为确认，确认说明列出收件人、抄送、密送、主题、附件和正文前 2000 字；完全访问下也确认。邮件助手设置页的说明「Full Access 不再弹窗」在我们的版本里已不准确，教程按新行为写。上游修好后删除该插件。**验收**：正式包里配一个测试邮箱，读信、存附件各一次；发信分别在普通权限和完全访问下各一次，确认框都出现且显示正文；点拒绝后邮件不发出。
    - **10-28 插件审计补强**（`tokenworks-mail-guard`，随 0.2.106）：一个收件人元素里含逗号、分号、尖括号、引号或空格的直接拒绝（上游只查 `@`，nodemailer 会拆成多个收件人）；会话日志里的 `reason` 不再带正文，正文只在确认框的 `displayReason`；追加系统提示更正上游「Full Access 不再弹窗」；下载附件前在 `.dsh-mail-assistant/` 写只含 `*` 的 `.gitignore`。guard 不可在插件页停用（负责人确认）。**验收**：`to` 写 `"a@x, b@y"` 时被拒、改成两个元素后正常确认；导出会话里搜不到正文；工作区是 git 仓库时存附件后 `git status` 不出现附件。
  - **0.2.105 插件升级（10-26 已完成）**：
    - `/btw` 1.0.5 → 1.1.0（核心 `8c93b89e`）。主要为了 1.0.9 的修复：1.0.5 在宿主晚宣告子代理时，旁问气泡里的工具调用（如 `ops_bash`）可能穿透拦截。1.0.6 起为复用主会话缓存不再收窄子会话工具列表，拦截只靠 `tools.guard`；1.1.0 放行仅发往父会话的 `send_message`，是否发回只由提示词约束。npm 来源证明指向 `v1.1.0`（`cb05744c`）且与 tarball 一致；负责人 10-26 从 tag 重新构建，`npm pack` 结果 SHA-256 `d5c3d439…25b6` 与 npm 包一致。复查记录见 EduWork `third_party/dsh-btw/NOTICE.md`。
    - `dsh-wechat` 0.13.3 → 0.14.0（核心 `7f1118fc`，三方合并 `c522b36..312e983`；此前文档误写为 0.13.2）。收录 `/status` 简要／详细、`/skill`、会话级 `/preset switch`、`/raw` 透传、完整显示任务完成回复（默认关）和打错命令只回用法；分支原有的 `malformedLocalCommand`（#14）改由上游的 `isMistypedLocalCommand` 承担，`/rq 理由` 现在也只回用法。同时收入本地克隆中的网络重试（iLink 网络失败重试 3 次、超时 40 秒并说明无法连接的主机；扫码轮询容忍 10 次以内断网），已提上游 [pan17/dsh-wechat#16](https://github.com/pan17/dsh-wechat/pull/16)，合并后下次同步时与上游对齐。不收上游发版脚本与工作流。1188 项测试通过。
    - 10-26 补：连不上微信服务器时提示到网络通开通对外访问或检查代理、VPN、防火墙（核心 `269cd4a1`，版本 `0.14.0-dev.20261026.2`，核心 `725029aa`）。起因是校园网用户只通 IPv6，而 `ilinkai.weixin.qq.com` 只有 IPv4，界面只显示 fetch failed。这条提示含学校信息，只留在核心副本，不提上游；上游 #16 只含不涉及学校的重试部分。0.2.105 正式包上验收：断开对外 IPv4 后扫码登录应显示这条提示。
    - literature 不升：随包的是 EduWork 分支 `@eduwork/dsh-literature` 0.1.4；上游 `@shlv` 0.1.3 只改了后台任务的 owner／result／killed 三处，分支 0.1.0 起已有。`@shlv` 0.1.2 的锁只留给历史构建。
    - dsh-mermaid（`2708cdf`、mermaid 12.2.0）、糯籽（`eb61536`）与 DSH rc.3 无新版本。
    - 顺带发现（升级前就存在）：rc.3 `source-probe` 的锁文件与 package.json 不同步，`npm ci --dry-run` 报 ERESOLVE（`dsh-browser-use` 要求 `dsh-brand` rc.3，树里是 rc.2），加 `--legacy-peer-deps` 后报 `source-map-js` 锁 1.2.1、清单要 1.2.2。这次升 `/btw` 只手改了它自己那一条。需按 AGENTS.md 的步骤从上游原版重新生成该锁文件。
    - **10-26 已修**：根因是合并公版 0.4.9 的 `92b297a2` 取了上游锁，冲掉了 `f3dc2fbe` 的安全修复版本（zod 4.6.6、fast-uri 3.1.9、source-map-js 1.2.2），`npm ci` 与 `npm-runtime.test.mjs` 都失败。核心 `eduwork-core-027` `7ad6e1f5` 以合并前的锁为底重建，按构建参数 `npm ci` 通过、`npm audit` 为 0；ip-address 随 imapflow 移出依赖树，删掉其 override。以后合并上游要对照 `docs/backports/DEPENDENCY-ADVISORIES.md` 核对两份锁。
  - dev 包验收：Windows 新安装器（首次安装、覆盖安装并关闭运行中的应用、卸载时保留数据后重装、正式版与测试版目录互不覆盖、开始菜单与桌面快捷方式）；`/btw` 1.1.0 的划词提问、主会话引用胶囊与批注、引用后主会话仍能调用工具、旁问要求执行命令时被拒、要求「发回主对话」时主会话只收到一条消息；微信 0.14.0 的 `/status`、`/skill`、`/raw once`、打错命令、扫码时短暂断网；10-28 新增的三个社区插件（核心 `7ecffc14`，各 NOTICE 末尾有逐项检查点）：rewind 只回退对话与连同文件回退、`edit` 改过的文件能还原、快照落在数据目录而非 `~/.dsh`、关掉快照清理后是否又被发行版默认值打开，archive-manager 侧栏仍能列出与新建工作区、归档恢复收藏可用、插件页没有在线更新、永久删除有确认，auto-continue 暂停时不发送、打开后断网只续两次、鉴权错误不重试，「关于 → 插件来源」三个都显示为「社区」；macOS 菜单「关于」「使用教程」「窗口」；启动页 Logo；退出过程中重新打开。
- 模式调整（2026-10-24）：设置 → Agent 预设分为「TokenWorks 预设」与「DeepSeek 预设」两组（另有用户自定义组）。
  - TokenWorks 预设：`tw-standard`（标准模式）、`tw-research`（科研）、`tw-teach`（教学）、`tw-study`（学习）。id 用 `tw-` 前缀、卡片标签显示「USTC」，避免设置页卡片标题被截断（dev 包里「科研…」）。四个暂时都是 DSH 标准模式的完整副本，由 `edition/distribution.json` 的 `agentPresets` 声明，Host 每次启动从锁定的 DSH 复制（含技能开关），后续版本再分化。
  - DeepSeek 预设：DSH 的 standard、ptc、minimal、cordis。standard 改显示为「DeepSeek 标准模式」，避免和我们的「标准模式」重名。
  - 新用户默认 `tw-standard`；对话框默认只有四个 TokenWorks 模式和 DeepSeek 标准模式，PTC、极简、创造默认关闭（`agentPresetDefaults`）。用户手动打开过的照常显示。
  - 老用户（首次运行新版时数据目录已有旧数据，记在 `.eduwork-agent-presets.json`）保持原默认 standard，PTC 也保持开启，以免已用 PTC 的会话失效。
  - 已知限制：模式名称是固定字符串，英文界面也显示中文；PTC、极简的开关沿用上游规则，开启「编程工具」后才在设置页出现。
  - dev 包验收：新安装与覆盖安装各一次，看默认模式、对话框列表、设置页分组；手动打开 PTC 后重启仍在；老用户原有 PTC 会话能继续。
- 议题：#24 自选默认工作区位置（先查 DSH 是否已有设置项）；#25 文件栏编辑、#21 工作区排序、#28 代码块字号。
- 待报告人信息：0xC0000005 崩溃的事件查看器模块名、#10。
- issuer 迁到 `https://id.ustc.edu.cn/oidc`（2026-10-24 改为随 0.2.104 发布）：0.2.104 换用配置源 `…/tokenworks-content/v2/`（`migrateFrom` 声明旧源），新源签名配置 issuer 为 `/oidc`，升级后每个用户重新登录一次；0.2.103 及更早继续读旧源（修订号 3、`/doc/oidc`，冻结）。发布顺序见[部署手册 1.5](DEPLOY-RUNBOOK.md#15-issuer-从-docoidc-迁到-oidc随-02104-发布)：bootstrap 加别名 → 服务器换同步脚本 → 签名发布 `content/v2` development → dev 包验收（升级迁移、重新登录、断网重启）→ 发布 stable → 发版。发版说明要写「升级后需重新登录一次」。
- 额度重置活动（「重置今日额度」）：客户端（tokenworks-usage 按钮、tokenworks-bootstrap `quotaResetUrl`）与服务端（claude-bootstrap `/quota-reset`）已完成，服务端开关默认关、未开时按钮不显示。等 llm 平台提供重置／兑换接口后在 claude-bootstrap `app/quota_reset.py` 实现 `QuotaResetter` 并开启；上线前在 dev 包里验收按钮、确认框与重置后的用量刷新。方案在仓库外 `notes/design/TOKENWORKS-QUOTA-RESET-2026-10-23.md`。
- CAD 图纸技能（0.2.13 起内置，默认关闭）：Windows 实机验证首次建虚拟环境流程、用真实图纸验收；评估 Windows 随包附带 LibreDWG。

## 10-28 插件审计后续（`docs/audits/plugins/`，44 份）

已随 0.2.106 处理：回退插件自动清理开关、自动继续同源校验、邮件页遮蔽与导航重复、发信确认补强（收件人、正文不落日志、提示词更正、附件 `.gitignore`）、失败排查只报系统提示词／注入上下文／思考过程的字数（TokenWorks `tokenworks-failure-report`）、文献插件拦截内网地址（核心 `literature-private-network-v1`）、几个插件里不存在的主题变量。10-28 负责人逐项定夺后又处理：微信只放行 `/compact` `/plan` `/goal` `/btw`，其余原生命令回「只能在电脑上使用」，`/perm switch` 不能切到完全访问或免审批（EduWork a8e0ef17）；`tool-browser` 装配时删去未挂载的浏览器工具、改名「网页搜索」（48896744）；去掉华东师大小花狮，已选的迁移到糯籽（fe555d8a，`distribution.omitPetSkins`）；8 个自有插件的界面一致性（见第 5 条）。远程访问、生图继续停用。

1. 〔误报，10-28 核实〕宿主写配置时由 `nativePresetPatches` 换上 `skill-control-native`，本机配置里 7 处、`dsh-skill-filesystem` 0 处；审计只看了 `composition.json`。原记录：**技能门禁未在桌面版挂载（中，功能）**：Web 装配（`assemble-eduwork-web.mjs`）用 `dsh-presets/skill-control.agent.cordis.yml` 替换预设里的 `skill-filesystem` 座位，桌面装配（`assemble-pinned-dsh-source-product.mjs`）只复制了 `@chatecnu-work/dsh-skill-control-native`，产品里没有挂载。后果：凭据、能力、停用三类过滤只影响 workbench 技能面板文案，Agent 侧技能清单不受控，例如没有生图服务时「生成图片」技能仍会出现。改法要先查桌面版随包技能是怎么加载的（产品里没有 `agent.cordis.yml`），再决定在哪一层接入；改后在 dev 包核对技能列表。
2. **失败排查的低项**（`tokenworks-failure-report`）：`failureUrl` 为空时按钮仍显示（前端应先调 `available()`）；未登录时提示成「提交失败」而非「请重新登录」；没有幂等键，双击或超时重试可能重复提交；预览条数取截断前的数；`sessionId` 由客户端传入。
3. **低风险、只记录**：btw 旁问的工具拦截 fail-open、`send_message` 写回主会话无确认（追上游改 fail-closed）；`dsh-request-concurrency` 排队无上限与超时；`dsh-browser-upstream` 结果扣留依赖上游 MCP 文本格式（升级 MCP 时复核）；`tokenworks-mail-guard` 按工具名 `mail_send` 匹配（升级 dsh-mail 时复核）；文献补丁两次 DNS 解析之间的重绑定未覆盖；远程访问（默认停用）的明文中继与白名单。
4. **小修**（各报告「建议」列）：`dsh-mermaid` 路由 `decodeURIComponent` 补 try/catch、`package.json` 的 mermaid 版本与随包 12.2.0 对齐；`activity-insights` 的 `cacheNamespace` 改 `tokenworks`；`artifact-preview` 导入请求体上限；`web-search-product` 端点校验；`skill-live` 按命名空间清缓存；`notifications` 回退分支；`knowledge-studio` 的 `.studio/office` 残留与 RPC 长度上限；`dsh-oidc` 错误文案不带服务端原文；`media-artifacts` 产品产物与源码不一致（先重建再复审）；~~`dsh-desktop-pet` 小花狮~~（已去掉）。
5. 〔自有插件与 mermaid、branding 已改，随 0.2.106，待 dev 包深浅色验收〕usage、models、bootstrap 换 DSH 按钮／输入框／开关，去写死颜色，字号与分隔线对齐，状态文字不再挤动按钮，「API Key」统一，邮件页可改邮箱，失败排查文案。10-28 第二批：账户菜单改用 DSH `Menu`＋`MenuItemButton`（教程、用量条目同步）；教程面板改 `Modal`；邮件页密码改 `SettingsSecretField`、展开行改 `DisclosureRow`；失败排查弹窗可展开查看将提交的原文；models 卡片改成设置行；通用页末行分隔线交给 DSH 处理；skins README 位置；mermaid 文案跟随语言、放大图标、去兜底色；branding 设置入口用官方图标并跟随语言、配色行字号与分隔线（只改 `src`，`lib/` 旧构建未重建）。上游包（workbench-native、oidc、memory、wechat、archive-manager、knowledge-studio 等）仍待 fork 或构建期补丁。原记录：**界面一致性**（与第二轮反馈第 3 项合并）：几乎所有插件都有自绘控件、写死颜色或兜底色、字号不合规（设置行 14/20、说明 12/18、`.5px` 分隔线），问题清单在各报告「界面一致性」表。先改我们自己的插件：bootstrap、models、skins、usage、guide、failure-report、mermaid、branding；上游包（workbench-native、oidc、memory、wechat、archive-manager、knowledge-studio 等）需 fork 或构建期补丁，排在后面。
6. **本校简化**：`dsh-media-openai` 若启用，预填学校网关与 `oidcProfileId`；邮件页「高级选项」里的上限三项可不显示；默认皮肤预置科大蓝（skins 报告建议，需负责人定）。
7. 〔已改，随 0.2.106〕**我们自己插件的低项**：`tokenworks-bootstrap` 的 `defaultModelStore.save()` 写文件没给 `mode`（应 0600，同包其他文件已给）；`tokenworks-mail-defaults` 失败文案把底层错误原文拼给用户；`tokenworks-models` 每 10 秒轮询 `list()` 无退避（还顺带触发 `nudge()`）；`tokenworks-mail-guard` 在发信开关关闭时仍先弹确认、批准后才被 `sendEnabled` 守卫拒绝（应在 guard 里先判开关）。
8. **上游与社区插件的低项（资源上限、日志）**：文献 arXiv 源码包 `gunzipSync` 解压后无总量上限（压缩炸弹）、失败详情带原始 URL 回给模型；workbench 导入会话 zstd 解压无上限、复制目录无总量上限；微信 CDN 下载无超时与大小上限、设置页 `readJsonBody` 无体积上限、登录二维码 URL 打进控制台；自动继续 `verbose` 默认开、会话 ID 进 host 日志，永久失败正则的否定前瞻无效；记忆删除后未 `VACUUM`／`secure_delete`；artifact-services 子进程继承全量环境、文档正文走命令行参数；归档插件自更新代码仍在包内（`updater:false` 已挡住，报告另提示构建期补丁在旧产品里看不到，出新包后核对 `lib/client.js` 哈希）。这类都要构建期补丁或追上游，按需挑。10-28 负责人决定：第 3、8 条低危暂不改、不提 issue，只记录。

## 待处理的问题

### 模型运行失败时提交本轮记录（2026-10-28 提出，已做，进 0.2.106，待 dev 包验收）

后端模型是学校自己的平台，模型类错误（如「model "deepseek-v4-flash" returned a completed response with no content」、流空闲超时、5xx）需要原始请求和返回才能排查。现有错误上报只发错误码、不发原文，这条原则不变；新增一条**用户逐次确认**的通道。

- **同意方式**：本轮运行失败时，在错误提示旁显示「提交给学校排查」，用户点了才上传；不点不发，不加默认开关。弹窗写明会上传什么。
- **范围**：只传出错这一轮，包括最后一条用户消息、发给模型的请求参数（模型 ID、上下文长度、工具列表名，不含工具输出全文）、原始返回或空响应、错误信息、请求 ID、客户端版本和时间。大小设上限，超过就截断并标明。
- **服务端**：ai-bootstrap 新增接口（与 `/report` 分开），按 OIDC 身份鉴权，单独存储，设保留期和访问权限，只给平台排查用。
- **核心调查结论（10-28）**：不用改核心，全在 tokenworks-bootstrap 里做。
  - 服务端监听 `agent/error`（带 agent、turn、step、error；dsh-wechat 已在用），用 `agent.session.snapshotEvents()` 取这一轮的规范事件：`turn/start`、用户消息、`assistant/attempt`、`assistant/message`、`llm/retry`、`step/end`、`turn/end`。模型 ID、`responseId`、`stopReason` 在 assistant 的 replay 状态里。
  - 原始 HTTP 请求体和返回体核心不保存，只能传会话事件。平台用 `responseId` 和时间去对服务端日志。
  - 客户端在 `conversation.chat.turnTail` 槽位挂按钮：这一轮没有正常收尾时这里也会渲染。
  - 核心自带的反馈和 DeepSeek 遥测（`message-feedback`、`session-telemetry-otel` 等）已由 `EduWork/dsh-host/distribution-policy.mjs` 关闭，不复用，也不能打开。
- **实现（10-28）**：客户端新插件 `edition/plugins/tokenworks-failure-report`（失败那一轮末尾的按钮、预览弹窗、宿主端整理与提交），bootstrap 新增 `failureUrl`/`submitFailure()`；服务端 ai-bootstrap `POST /failure`（必须登录、只写 `failures/failure.jsonl`、保留 30 天、每人每天 20 次，运维用 `tools/failure_report.py` 按编号看）。记录只给模型平台运维。
- **验收**：部署服务端后，在 dev 包里制造一次失败（如把模型改成不存在的 ID 会报 4xx，不算；用平台测试模型返回空内容），看按钮、弹窗（深浅色）、编号，再用 `failure_report.py --show` 查到这一条。
- 隐私说明和 bootstrap README「错误上报」一节要同步改。

### 10-29 全面审计的后续（`docs/audits/2026-10-29-full-audit/`，已处理，进 0.2.106）

属实的都已修：更新中途被打断后自恢复（高危）；开机执行计划更新时的竞态；复制历史数据的时间不计入启动时限；旧下载清理；`copyFileReplace` 不再先删目标；GitHub 开发版恰好 200 个时的翻页；开始菜单快捷方式删了不再重建；公版 GitHub 清单写 `baseVersion`；发布页附件建页前与 CI 构建记录比对（P1）、上传后回读安装包哈希（P2）、发版结束列出未写入更新源的平台（P4）；dsh-literature 锁补许可证与 npm 字段；tokenworks-updates 加 `.gitattributes`，README 和部署手册补了 development 镜像、旧内容源 revision、Linux 双前缀的说明。

核实不成立或无需改：T4（`/report` 的 reason 规则已允许这些形态）；D1（`pnpmLockSHA256` 是上游源码 `pnpm-lock.yaml` 的哈希，构建时 `prepare-eduwork-build-tools.mjs` 会校验）；D2（`npm-runtime.test.mjs` 已断言全部 8 项覆盖，现已加进 GitLab `check`）；dsh-literature 的 `baseline` 不适用（历史锁，0.2 候选用 `@eduwork/dsh-literature`）；P3、T2、T3、U4 属运行或流程口径。

仍可做：健康握手超时前先温和关闭再强杀（现在只在新版本没通过自检时才会走到）。

### 0.2.101 发布后（2026-10-19）

- **窗口黑屏，重开仍黑（Windows）**：标题栏与托盘正常，页面区域全黑，无错误弹窗；报告人当晚两次。判断为显卡驱动与硬件加速不兼容（GPU 进程失败后不再出画面）。核心 `ab121ab`：10 分钟内 GPU 进程异常退出 2 次自动切换「兼容显示模式」（关闭硬件加速）并询问重启，托盘菜单可手动开关；GPU 退出与页面无响应写入 `desktop-host.log`。临时办法：`EduWork-Electron.exe --disable-gpu`。待：Windows dev 包验证托盘开关与 `chrome://gpu`，向报告人要显卡型号与日志。
- **「学校模型配置尚未获取」/未注册**：以服务端为主，2026-10-19 bootstrap 已部署：审计记平台原始码、查询未建档仍尝试 provision、准入拒绝记原因、同人请求合并、未建档短暂缓存、按用户限流。10-20 数据：10-19 起新用户 494 人，放弃 43 人（未注册 22、准入拒绝 19，带原因的全是身份类别 `claim-value:20`）。0.2.102 改为底部通栏说明原因（TokenWorks `ecc2c59`）。10-20 审计确认：首次未注册的 15 人（`409 provision/user_not_registered`）全部在中位 3 分钟后拿到 `llm_key:created`，即 bootstrap 的创建请求让平台自动开通，用户无需去网页注册；提示改为「正在开通，请稍候」。类别 20 经负责人决定不开放（2026-10-19），通栏提示「词元工坊只对在校师生开放」。界面在看时未注册、Key 停用至多每分钟重取一次，不再等最长 10 分钟的退避。统计：`claude-bootstrap/tools/onboarding_report.py`。 **#30（2026-10-22，随 0.2.103）**：0.2.102 用户平台上已有 Key（自有项目「制程整合工程师」），但 10-19 至 10-20 三十多小时内 bootstrap 一直回 409 `llm_enrollment_required`，客户端始终显示「通常几分钟内自动完成」。客户端：同一次运行中「开通中」超过 30 分钟，通栏与账户按钮下方改为「开通超出预期时间」，可点击打开平台并提示反馈。服务端原因待查：按审计 detail 区分 `resources/…`、`provision/user_not_registered`、`provision-failed/enrollment_stale|enrollment_unverified`，并核对令牌 `zjhm` 与平台账号是否同一学工号。
- **更新后插件报 `{{cwd}}` 未知变量**：DSH 0.2.1 删除该变量，0.1.x 旧预设仍带。核心 `ab121ab` 迁移旧预设时去掉。0.2.x 界面新建的智能体是否也受影响，待报告人说明存放位置。
- **做题时黑屏（`--disable-gpu` 后仍出现）**：不只是显卡问题，怀疑页面卡死或内存耗尽。0.2.102（核心 9dc87c8）：页面无响应超过 30 秒时，把页面、全部进程和系统剩余内存写进 `desktop-host.log`，并询问「界面无响应，是否重新加载？」；重新加载只刷新界面，任务继续。待：请用户反馈黑屏时窗口能否拖动、任务管理器里的内存截图、诊断包，以及当时题目内容的特点。
- **Windows 更新下载两次 → 后台静默更新（0.2.102，核心 332052f）**：每 6 小时检查一次。Windows 在后台下载，下次启动时安装；macOS 由 Sparkle 默认自动下载，退出时安装。下载完成后每个版本只提示一次，托盘可「重启以完成更新」。后台失败只写日志，不弹窗。增量包拼装结果写入 `data/state/updates/update-trace.jsonl`，记为 `delta-applied` / `delta-fallback` / `delta-unavailable`，并附原因（文件名、哈希/大小/缺失，路径已脱敏），诊断包会收集该文件。待：拿到用户的 trace 后，查明哪些安装文件被改写，修复增量包的根本问题。
- **组织公告横幅**：bootstrap `CLIENT_BANNERS_JSON` 按客户端下发；词元工坊显示为窗口底部通栏（`shell.bottom`，TokenWorks `348b815`），待 dev 包验收。
- **错误上报（0.2.102 发布）**：2026-10-20 负责人决定**默认开启**，只上报到学校服务器，不用任何第三方服务，并放进 0.2.102。
  - 服务端：claude-bootstrap `ddcacbf` 新增 `POST /doc/claude/report`。字段白名单校验，带令牌只换 `sub_hash`，不记 IP；记录写在审计卷的 `reports/report.jsonl`（原计划 `/data/reports`，改到已有的卷上，部署不用加卷），按天轮转，保留 90 天。报表：`tools/error_report.py`。
  - 客户端：tokenworks-bootstrap `lib/error-report.js`，不改核心。读崩溃报告文件名、`update-trace.jsonl`、`desktop-host.log` 的启动记录和已知错误行，只发类型、原因码（阶段名、白名单错误码、固定词）、次数、版本、系统、匿名安装 ID。
  - 开关在「设置 → 通用」：「关于」页只开放了品牌标志插槽，放不下开关。
  - 待：登录须知（oidc-proxy 词元工坊客户端的 terms 正文，在服务器配置里）补两三句说明；nginx 确认 `/doc/claude/report` 转发到 bootstrap。
  - 诊断包：用户主动点「发送诊断信息」才上传脱敏日志，存同一台服务器，返回的诊断编号即文件名。

### 打开一两分钟后页面崩溃（`renderer exited: oom`，2026-10-24 反馈，Windows，挂起等报告人）

10-26 核心 `9d7040bd` 加了界面内存记录（`dsh-electron/src/memory-watch.mjs`）：每 15 秒采样界面进程、全部进程和系统空闲内存，保留最近 20 次；界面超过 1.5 GB 或系统空闲低于 512 MB（macOS 不判断空闲）时记一行 `[desktop:memory]`；界面异常退出或无响应时把采样写入 `desktop-host.log`。0.2.105 起再有人报崩溃，日志里能看到崩溃前约 5 分钟的内存变化。当前打开的是哪个会话，外壳拿不到（页面地址不带会话 id），需要时再看能否由页面上报。

10-25 另一例（Windows，0.2.12）：把手机 QQ 聊天记录备份（`.bak`，约 10 MB，二进制）拖进新会话后界面卡死，反复重开无效，最后从任务管理器结束（日志里两次 `exited with 1073807364`，即 0x40010004 被外部结束）。该会话文件只有 1 KB，内容没写进去；最大的会话约 1 MB（压缩后），都是旧会话。0.2.12 不记录界面崩溃，原因无法确认，推断是界面整块读入大附件时卡住。已建议升级并用电脑版 QQ 导出 txt。上游 10-19 之后改为附件加入即上传（`9be99a0e28` 等，rc.3 之后），随下次运行时升级带入；之前可考虑在外壳或预设里限制附件大小。

报告人 10-23 晚跑了开 6 个子智能体的大任务，期间学校配置服务返回 504（连不上模型），随后显卡进程崩溃、Host 以 `0xC0000409` 原生崩溃。此后每次打开应用，过一两分钟页面就以 `oom` 退出，不对话也一样，重启电脑无效。10-18（0.2.0-rc.2）已有过一次。日志里 Host 启动时也多次内存耗尽，但崩溃时自身堆只有 36–65MB（`Committing semi space failed`），说明是整机提交内存用光，不是单个进程触顶；Host 从启动到窗口加载要 50–140 秒（正常几秒）。怀疑启动时加载了那次任务留下的超大会话数据。DSH 首屏只取最近一页（最多 500 条消息），但没有字节上限。已请报告人提供：系统内存与提交上限、数据目录 `%LOCALAPPDATA%\tokenworks-electron\dsh` 最大的 15 个文件、崩溃前任务管理器截图。之后再定：我们的主进程（`dsh-electron/src/native-desktop.mjs`，不是上游 `main.ts`）在页面 `oom` 时记录系统内存、错误上报区分 `oom`、诊断包收进 `crash-*.log`（目前不收）；若确认是单页过大，再给 DSH 提 issue。

10-24 报告人回传：物理内存 7.8GB、提交上限 9.8GB（页面文件约 2GB），查询时可用提交为 0。数据目录最大的文件只有 8MB（内置浏览器缓存），会话文件最大 2.8MB（`sessions\--F-dsh--` 下三个，zstd 压缩），「会话数据超大」的猜测基本可以排除。任务管理器截图里两个 EduWork-Electron 进程 56MB、31MB，node（Host）296MB，已提交 5.3/9.8GB，像是崩溃后或刚启动时截的；另外机械硬盘占用 100%，火绒常驻。现在的判断：打开后一两分钟内有进程把整机约 4.5GB 余量吃光，Host 自身堆不大，嫌疑在页面进程或内置浏览器。下一步请报告人：任务管理器「详细信息」加「提交大小」列，打开应用后每隔 30 秒按提交大小排序截图，直到崩溃；临时把 `sessions\--F-dsh--` 剪切到桌面再打开，看是否还崩；同时可先把虚拟内存调到 8–16GB 缓解。

10-24 晚报告人把 `sessions\--F-dsh--` 移走后不再崩溃。同期 5 秒采样（`tw-mem2.txt`，22:30–22:36 约 5 分钟，PID 不变即未崩溃）：可用提交稳定在 3.8–4.0GB，Host（node）274→351MB、页面进程（EduWork-Electron）206→288MB，无暴涨。触发条件因此回到那个项目的会话数据：会话文件是 zstd 压缩的 JSONL，2.8MB 解压后可能是几十到上百 MB，先前按压缩后大小排除「数据超大」不成立。下一步：请报告人把三个文件逐个放回，找出触发崩溃的那一个；征得同意后取回该文件，本机解压看消息数、单条最大字节（多为工具输出或图片 base64），在 macOS 上导入复现；确认后给 DSH 提 issue（首屏按字节限制、超大工具输出截断显示），客户端侧仍按前面计划在页面 `oom` 时记录系统内存并收进诊断包。

10-24 代码排查（未定根因，挂起）：DSH 打开会话时整份读入、全部解压并建成事件对象，没有字节上限；历史搜索索引（`dsh-session-query-sqlite`）对版本过期的会话也一次性全部载入后才写库。本机 2MB 会话解压后 8.4MB（4 倍），按此比例 2.8MB 只有十几 MB，单靠体积不足以吃掉 4GB 余量，除非压缩比异常。另两种可能：Host 原生崩溃留下不完整的末尾帧，读取走残缺帧恢复路径；崩溃时未结束的后台任务或子智能体在重启后被接续处理。**待办**：请报告人用 `tools/probes/session-size-probe.mjs`（只输出大小与事件类型，不含对话内容）对移走的 `--F-dsh--` 跑一遍并回传，按结果分别走「载入字节上限」「残缺帧复现」「接续处理」三个方向；都不中再逐个放回文件定位。

10-25 取回整个 `--F-dsh--`（8 个会话）本机分析（仍挂起）：
- 排除了两个猜测。全部能完整解压，没有残缺帧；每个会话都以 `turn/end` 正常结束，没有未结束的任务。
- 触发条件：报告人确认不是一启动就崩，而是点开大会话时崩，机器是 Win10、8GB。
- 大会话是主会话 `aa9f761f` 和由它分叉出的 `44ca8f04`、`dae340bd`，再加子智能体 `1e1fe377`。分叉和子智能体各自复制了整份父会话历史，单个解压后 6～11MB、2000～2500 条事件。
- 体积大头是助手消息内嵌的逐 token 流（`data.stream` 的 `texts`/`dt`）：单条消息最多 1.3 万片，单个会话 42 万～45 万片，全部会话共 168 万片。
- node 直接解析全部 8 个会话只占 84MB 堆。所以爆掉的不是读文件，而是页面打开会话时的展开与渲染。日志里 7 次 `renderer exited: oom`，`Committing semi space failed` 说明是向系统要提交内存失败；页面 JS 上限约 4GB，但整机可用提交只有约 3.9GB。
- macOS 隔离数据目录（`EDUWORK_DESKTOP_TEST_DATA_ROOT`）复现未成：会话头的 cwd 是 `F:\dsh`，侧栏列不出来，要改会话头才能点开。
- 临时办法：只移走那 4 个大会话；或把虚拟内存改回系统管理。
- 待定：给 DSH 提 issue，请打开历史会话时不把已结束回复的逐 token 流整份发给页面，或改为分段加载；帮助文档写入「Win10 8GB 打开超长会话会崩」的已知问题。

10-26 QQ 一例后续（**已解决**，10-26 现场恢复 `lnkfile` 键后快捷方式正常）：报告人给了全部权限让智能体处理那个 `.bak`，之后桌面所有快捷方式变成白纸图标，打开本地 `.lnk` 弹「来自 Internet 的文件」安全警告，像是 `.lnk` 关联被改，已给恢复步骤（`assoc .lnk=lnkfile`、删 `FileExts\.lnk\UserChoice`、`Unblock-File`）。新日志（`bugs/qq/desktop-host (1).log`）里没有界面崩溃或 oom 记录，每次退出都是 `1073807364`（被外部结束）；10-25 23:45 0.2.12 连内置启动页都加载失败（`ERR_FAILED`），时间与快捷方式出问题吻合；升级 0.2.104 后能正常启动。是哪条命令改的关联要看 10-25 晚那次会话文件，日志里看不到。待定：开全部权限时，改注册表、`assoc`、`ftype` 这类改系统设置的命令是否仍要求确认。

10-26 复核日志时间线（UTC+8）：10-25 22:41 起 0.2.12 运行一次，约 1 小时后被外部结束；23:45 再开时启动窗口（`data:` 内置页）即 `ERR_FAILED`；00:08 才首次启动 0.2.104。所以关联很可能在 0.2.104 之前、0.2.12 那次会话里就已被改坏，「升级后又试一次才坏」的说法与日志不符，现场要请报告人回忆顺序。三次 `1073807364` 中前两次最后输出是 wechat 登录超时，后一次是 `@napi-rs/canvas` 缺失警告，均无 oom 和原生崩溃，更像是用户在任务管理器里结束或关机；`ERR_FAILED` 加载 `data:` 页本身也可能是同一原因（系统 URL/协议关联或安全区设置被改）的连带症状，现场一并核对。

现场步骤（征得报告人同意后再改；删除类命令由运维本人执行）：
1. 只查不改：`assoc .lnk`、`ftype lnkfile`（正常为 `.lnk=lnkfile`，`ftype` 无输出也属正常）；`reg query HKCR\.lnk /s`、`reg query HKCR\lnkfile /s`（应有 `IsShortcut`、`NeverShowExt`、shellex 下的 IconHandler `{00021401-0000-0000-C000-000000000046}`）；`reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.lnk /s`（正常无 `UserChoice`）；`reg query HKCU\Software\Classes\.lnk /s`（正常不存在，存在即用户级覆盖）；PowerShell `Get-ChildItem "$env:USERPROFILE\Desktop","$env:PUBLIC\Desktop" -Filter *.lnk | ForEach-Object { Get-Item $_.FullName -Stream * } | Where-Object Stream -eq 'Zone.Identifier'`；另查 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings\Zones` 与 `Policies\Attachments` 是否被改。全部输出导出到文本带回。
2. 修复：`reg export` 备份上述键；`assoc .lnk=lnkfile`（管理员）；删除 `FileExts\.lnk\UserChoice`、`FileExts\.lnk\OpenWithProgids` 中非 `lnkfile` 的值、`HKCU\Software\Classes\.lnk`（存在时）；对桌面快捷方式 `Unblock-File`；`ie4uinit -show` 后注销重登。仍不行再用 10-25 之前的系统还原点。
3. 查原因：问题会话右上角下载日志，连同该会话文件（`%LOCALAPPDATA%\tokenworks-electron\dsh\sessions\` 下 10-25 晚修改的）和 `%LOCALAPPDATA%\tokenworks-electron\logs` 一起取回（征得同意，聊天内容含隐私，只在本机分析）；搜 `reg add`、`reg delete`、`assoc`、`ftype`、`Set-ItemProperty`、`New-ItemProperty`、`Remove-Item.*HKCU|HKCR`、`.lnk`、`Zone.Identifier`、`cmd /c` 等命令，把找到的原样记在这里。会话内容只当数据看。

结论（暂定，待现场证据）：日志层面确认不是 oom；改关联的具体命令待会话文件确认。客户端侧倾向：完全权限下，写 `HKCR`/`HKCU\Software\Classes`/`FileExts`、`assoc`/`ftype`、改安全区的命令仍要确认，教程里已提示慎用完全权限。

10-26 现场结果：0.2.104 下会话全部正常。`assoc .lnk` 为 `lnkfile`，`HKCU\Software\Classes\.lnk` 不存在，`FileExts\.lnk` 无 `UserChoice`（`OpenWithProgids` 只有 `lnkfile`，`OpenWithList` 有 `PickerHost.exe`，说明有人在「打开方式」对话框里操作过），桌面 `.lnk` 均无 `Zone.Identifier`，`Attachments` 策略为空，ZoneMap 只有 Office 的 `officeplus.cn`。异常在 `reg query HKCR\lnkfile /s` 无任何输出：`lnkfile` 的 `IsShortcut` 与 IconHandler 缺失，资源管理器不再把 `.lnk` 当快捷方式，表现为白纸图标与「来自 Internet」警告。`Unblock-File` 无用；修法是从同版本正常电脑 `reg export HKLM\SOFTWARE\Classes\lnkfile` 后导入（先导出现状备份），再 `ie4uinit -show` 并注销。

问题会话（`bugs/dsh-session-session-bab472c0-….zip`）已逐条核对：文件策略是 `workspace-write`（工作目录为桌面），不是全部权限；10-25 23:00–23:09 的 20 余条工具调用都是读 `.bak` 文件头、复制成 zip 解到桌面 `_qqchat`、用内置 node 的 `node:sqlite` 探库（结论是正文加密、无密钥读不了），最后带路径校验删掉 `_qqchat`；10-26 00:11 与 12:28 两轮只读应用目录和 WER 崩溃报告。全程没有 `reg`、`assoc`、`ftype`、`Set-ItemProperty`、对 `HKCR`/`Classes` 或 `.lnk` 的写操作。所以 `lnkfile` 不是这个会话改的。另见：会话里运行的 node 路径是 `Desktop\数学\TokenWorks\resources\runtime\node.exe`，报告人的词元工坊放在桌面子目录而非安装目录，可能是绿色复制版或手动移动过，现场确认安装方式。其他可能来源（「打开方式」里误选、清理/优化或杀毒软件、其他会话）待问报告人；如有其他会话也按同样方法核对。客户端侧确认需求的倾向不变。

10-26 已解决：现场恢复 `lnkfile` 键后快捷方式图标与打开均恢复正常，本例关闭。遗留一项产品问题另行决定：完全权限下改文件关联、`HKCR`/`Classes`、安全区的命令是否仍要求确认。

### 在线更新到 0.2.104：自检因配置服务超时失败，回滚又删不掉 `vk_swiftshader.dll`（2026-10-26 反馈，Windows，自定义目录 `D:\USTC-agent\TokenWorks`）

更新窗口停在「启动自检」：新版本启动到 `publisher-content` 阶段连配置服务超时（`UND_ERR_CONNECT_TIMEOUT`），向更新器报告启动失败；更新器随即回滚，但删除新版 `vk_swiftshader.dll` 时拒绝访问，「自动恢复未完成」，旧文件留在 `data\state\updates\transactions\0.2.104\backup`，安装目录处于半新半旧状态。两个缺陷：
1. **网络失败不该判为新版本坏了**：`preparePublisherContent`（EduWork `dsh-host/publisher-bootstrap.mjs`）在没有可用配置修订时联网下载，失败即抛 `EDUWORK_BOOTSTRAP_REQUIRED`，自检随之失败。回滚解决不了网络问题。计划：更新自检期间这类网络错误（超时、连不上）仍写 `health.ok`，由新版本自己显示重试界面；另查清 0.2.103→0.2.104 为什么需要重新下载配置（是否与登录地址迁移有关）。
2. **回滚不重试**：`dsh-desktop/internal/updater/apply.go` 的 `rollback` 对 `RemoveAll`/`Rename` 只试一次。新版本自己报失败后主进程可能已退出，`stopUpdatedProcess` 见主进程已退出就跳过 `taskkill /T`，残留的 GPU 子进程仍占着 `vk_swiftshader.dll`；即使 taskkill 了，Windows 释放映像也有延迟，杀毒软件扫描也会短暂占用。计划：回滚前结束安装目录下仍在运行的进程，删除/还原遇到拒绝访问或共享冲突时退避重试约 15 秒。
10-26 报告人重试后更新成功，说明自检失败只是一时网络超时，回滚留下的半新半旧状态被下一次更新覆盖。两项修复已在核心 `fe26f2c9` 完成，随 0.2.105 发布：自检阶段发行配置下载只因网络失败（超时、DNS、连接被拒绝或中断）时，仍确认自检通过，由失败页提供重试，证书错误照旧回滚；回滚的删除与还原每步最多重试 15 秒。没有加「回滚前按安装目录结束进程」，先看重试够不够用。Windows 回滚测试只做了交叉编译，要在 Windows 构建机上跑。

### 选择工作区后没有反应（2026-11-01 反馈，Windows，挂起等诊断编号）

一位老师在首页「选择工作区」选了 `D:\ProgramData\词元计划\科研工作区`，点「选择文件夹」后界面没有任何变化，也没有弹窗；版本未知。按代码排查：建工作区失败会弹「文件夹错误」对话框（DSH `ui-workspace/src/client/WorkspacePicker.tsx` 的 `adoptDirectory`），没有弹窗只剩两种可能：①选择窗口返回 `null`，界面按取消处理且不提示（`dsh-electron/src/directory-picker.mjs`：选择期间主窗口导航、窗口对象变化，或上一次选择未结束时再次点击）；②`createWorkspace` 一直不返回，界面停在处理中（工作区服务卡住，以往原因是 `workspace.json` 带 BOM 或异常会话目录，但那两次都有「workspaceController 不可用」提示）。`D:\ProgramData` 不在 `workspaceaccess` 的系统目录排除范围内（只比对 `%ProgramData%`，即 C 盘），中文路径无影响。已请老师：发送诊断信息并给出编号和版本号；完全退出后重开再选一次；换「文档」下的新文件夹试一次（换了也不行偏向②，重开即好偏向①）；临时先用「文档」下的文件夹。拿到诊断后看 Host 日志与 `desktop-host.log` 中那次建工作区的记录。若是①，改为选择被丢弃时给出原因提示，而不是静默当作取消。

### 长会话「继续」与 `/compact` 都报 `Connection error`（2026-10-26 反馈，挂起，报告人会带电脑来现场看）

会话「知识库问答系统架构预研」40 轮 694 步、累计 234M token，之后每次「继续」都以 `TRANSPORT` / `Connection error.` 失败，新会话正常。会话日志里该次请求 `usage` 全 0、无 HTTP 状态，服务端没处理就断开。`/compact` 也要把整段历史发给模型，同样失败；DSH 手动压缩在摘要阶段的任何失败都报成 `Compaction could not produce a useful summary`（`compaction-basic/src/region.ts` 的 `throwManualFailure`），掩盖了连接错误。claude-bootstrap 的 nginx 不经过模型请求，查不到；猜测是请求体过大被模型网关或本机代理（日志 `systemProxy: true`，装有 Clash）断开，未验证。现场要做：看会话文件大小与大块工具输出；关代理重试；新会话发长文本对照。待定：连接错误区分网络与请求过大并提示压缩或新开会话；向上游提压缩失败时带出底层原因。

### workspace.json 带 UTF-8 BOM 导致工作区与历史对话不可用（2026-10-23 反馈，Windows）

文件开头有 BOM 时 DSH 存储后端解析失败，工作区服务激活失败（`workspaceController is unavailable`），会话服务随之挂起、历史对话空白。BOM 非 DSH 写入，多为 PowerShell 5.1 `Set-Content -Encoding UTF8` 或记事本保存。核心 `e894d03` 对 dsh-storage-json 0.2.1-rc.2 打哈希锁定补丁，读取时去掉 BOM（见 EduWork `docs/backports/STORAGE-JSON-BOM.md`），不向上游提 PR，等 DSH 修复后删除补丁。旧版用户的手动修复命令也在该文档。

2026-10-04 起的「创建工作区提示 workspaceController 不可用」报告是同一类症状：当时根因是导入会话的存储目录与头部 `cwd` 不一致，0.2.5 已让目录枚举跳过异常会话，恢复步骤见 [会话恢复指南](SESSION-RECOVERY.md)。再有此报错时先查 `workspace.json` 是否带 BOM，再查异常会话目录。

### 模型流空闲超时（2026-10-10 反馈 300000ms；2026-10-21 平台拥塞时大量 180000ms）

2026-10-29 第三种形态（同学反馈）：平台上的 deepseek-flash 不按流式输出工具参数，一次写长文件时参数生成完才整体发来，期间无数据，180 秒内写不完就超时；qwen flash 流式输出工具参数，不受影响。0.2.106：`STREAM_IDLE_TIMEOUT_MS` 回到 300 秒；系统提示 `tokenworks-bootstrap:chunked-edits` 要求每次工具调用不超过约 200 行；超时报错附分块与换模型建议（`campus-network.js` 的 `IDLE_TIMEOUT_HINT`）。待观察：错误上报里 `llm-timeout` 次数是否下降；待平台确认 deepseek-flash 的工具调用解析器能否开启流式参数。

网关卡住时 pi-ai 默认等 300 秒才报错，失败后 DSH 还会自动重试，用户可能白等十几分钟。计时从发请求前开始，包含首字等待。0.2.9 起 bootstrap 给学校网关设 `streamIdleTimeoutMs` 180 秒（`provider-config.js`），经 dsh-oidc 原样传给 pi-ai。待验收：长上下文、高思考强度请求不被误判超时。

2026-10-21 大量用户报「pi-ai stream idle timeout after 180000ms」。平台面板显示请求量平稳（约 500 次/分），21:00 起排队等待 P99 达 1.9 分钟、首字延迟 P99 约 1.2 分钟，尾部合计超过 180 秒；输入/输出 Token 比 75，几乎全是长上下文 Agent 请求。根因在平台容量，已请平台方核查 21:00 前后实例状态与前缀缓存。客户端（0.2.103）：重试从 2 次降为 1 次、首次重试前等 5 秒（`RETRY_POLICY`，按路由生效，限流和 5xx 同样只重试 1 次），避免拥塞时重发长上下文加重排队；核心 `41a66b2` 把该报错改为中文说明（错误码仍为 TIMEOUT），并写固定日志标记 `[llm] stream idle timeout: <路由>/<模型>`；错误上报新增 `llm-timeout`（只含模型 ID 与次数）。180 秒不改。

2026-10-23 用户报告另一种形态（Windows 0.2.102 及以前，deepseek-flash、High、约 5 万 Token 上下文）：不是首字排队，而是**流式输出中途静默**。10-21 一次任务 11 次请求全部是「连续输出 250–1050 秒 → 无数据、无错误、不断开，恰好 180 秒后客户端中止」，10-22 另一项目复现；同时段短请求正常。判断在网关或推理后端：长响应中途停止推送，既无 keep-alive 也无错误或断连。客户端调大超时无用（连接已不会再有数据），已请平台方按请求时间核查长流中断原因（实例重启/摘除、代理最长连接时长、输出上限是否未返回 `finish_reason`），并在生成期间发送 SSE 注释 keep-alive、无法继续时返回明确错误。0.2.103 的重试 1 次可减少重复等待；断点续写需要上游支持，暂不做。

同日错误上报：后台更新失败 54 台（约三成，三平台都有）全被归为 `background/other`，因为更新模块报错是中文、状态码在全角括号里。0.2.103 起上报识别全角括号状态码，并把已知中文报错映射为固定词（manifest、feed-url、unavailable、busy、unknown 等），原文仍不外发。待新版上报后再定位。

2026-10-26 汇总 10-23 至 10-26 的上报（2274 条，按「出问题机器 / 该版本上报机器」看）：0.2.104 已基本解决启动时 `profile-write` 失败（102：71/349，103：45/376，104：1/140）和后台更新 `timeout`（103：92 台，104：1 台）。**Host 崩溃没有改善**：占各版本上报机器的 15%/24%/24%，96% 在 Windows，每天 60–70 次。后台更新失败的 `background/other` 仍有约四分之一，`manifest` 失败只出现在 Linux（80 次）。启动慢（超过 60 秒）392 次全在 Windows；显卡进程退出 13 次。上报只有粗分类，看不出崩溃的退出码，也看不出 other 是什么。0.2.105 的上报补充三项，仍不外发原文：崩溃报告读开头 2 KB，只取退出码和固定词（`host/external/0x40010004`、`native/0xC0000409`、`oom/…`、`exit/SIGKILL`）；认不出的报错发 `other-<6 位指纹>`（去掉路径、数字和非 ASCII 后取 SHA-256 前缀，同类报错可以归在一起）；新增 `memory-high`（界面内存 1.5/2/3 GB 档）和 `memory-low`。0.2.105 上报回来后再定位 Host 崩溃，并单独查 Linux 的 manifest 失败。

2026-10-26 晚复核（10-20 至 10-27 共 2621 条，833 台）：Host 崩溃 406 条、284 台，205 台只崩过 1 次，不是少数机器反复崩；按北京时间 23:00–00:59 占 29%，23:40–00:30 最密，凌晨几乎没有，和睡前关机吻合。原因：Windows 关机或注销时常先以 `0x40010004` 结束 Host（控制台子进程），窗口还没收到 `session-end`，外壳 `reportFatal` 只看 `isQuitting()`，于是写崩溃报告、弹恢复框，下次启动上报为 `crash/host`。核心 `8a9cd087`（`dsh-electron/src/session-end.mjs`）：外部结束（`0x40010004`、`0xC000013A`）先等 5 秒，期间收到 `query-session-end`、`session-end` 或 `powerMonitor` 的 `shutdown` 就只写一行 `desktop-host.log`、不报崩溃；会话结束期间的任何失败都不报；`query-session-end` 可能被别的程序否决，只在 60 秒内有效。随 0.2.105 发布。**验收**：Windows 正式包开着应用直接关机，再开机后日志目录没有新的 `crash-*-host.log`，`desktop-host.log` 有「ended by system shutdown or logoff」；任务管理器结束 Host（node）仍出崩溃报告。0.2.105 上报回来后看 23–01 点的峰是否消失，剩余的按退出码分 `external`/`native`/`oom` 再定。

2026-10-28 复核（全部上报，后三项按 10-24 或 10-27 起）：0.2.105 起才有指纹、退出码与内存事件，多数「新问题」是新上报项。①`memory-low` 279 台 4763 次，全是 0.2.105：8 GB 机器空闲内存在 512MB 上下来回，每次穿过都记；同期 `renderer/oom` 5 次、`host/oom` 1 次，与崩溃无关。核心 `memory-watch.mjs` 改为回升到 1GB 才重新计。②`update-failed` 按 Go 更新器报错反算指纹：`other-fa54f0`（121 台，0.2.105 Windows）是 `lookup id.ustc.edu.cn: no such host`，`other-781155` 是 `EOF`，`other-176806` 是本机代理 `proxyconnect` 被拒，`other-668ce5` 是 `wsarecv` 连接中止；另有 `timeout`（`context deadline exceeded`）100 台。推断多为唤醒后网络未就绪时后台检查，可在校外核对 `id.ustc.edu.cn` 解析是否稳定。0.2.103／0.2.104 的 700 条 `background/other` 无指纹，推断同类。macOS 0.2.105 的 `other-d598fb`、`other-10fad4`（共 16 台）是 Sparkle 报错，待拿到 `desktop-host.log` 对原文。③`startup-failed / profile-write/other-aaa79f`（59 台）是 "Desktop is shutting down"，即启动途中关窗口；`profile-write/other` 174 台都在 0.2.102／0.2.103。④10-27 起 0.2.105 的崩溃以 `host/external/0x40010004` 最多（21 台：外部结束但 5 秒内未见关机信号）；报表不分时段，23–01 点的峰是否消失待 0.2.105 用户增多后再看；一台 Windows 0.2.105 有 6 次 `host/native/0xC0000005`。已改，随 0.2.106：上报新增 `dns`、`proxy`、`network`（EOF、wsarecv、connectex 等）、`shutdown` 归类（TokenWorks `7641a74c`），服务端只校验格式，无需改。待办：报表工具加按北京时间分时段；0.2.106 上报回来后确认 `background/dns` 替代 `other-fa54f0`、`memory-low` 次数接近机器数。

### 功能建议：工作区之间排序（#21）

属于 DSH 侧栏与对话界面能力，先查 DSH 有无扩展点，无则整理后向上游提议。

### 启动长时间停在「正在准备本机工作环境」（2026-10-10 反馈，待验证）

Windows 0.2.7、0.2.8 多次启动卡在 `host-start` 五分钟左右。日志显示用户导入的 `im-qqbot` 插件未配置凭据时在启动阶段循环扫码，疑似拖住 Host 就绪；内置微信插件的扫码在后台进行，不阻塞。崩溃报告写成「host exited with 1073807364: [dsh-wechat] login failed」，其中 `0x40010004` 是进程被外部结束（用户关闭），报告却把 stderr 最后一行当成原因；核心 `603a895` 已改为对 `0x40010004`、`0xC000013A` 写明「从应用外部结束」，stderr 只作为最后输出附上。待办：请报告人移除 `im-qqbot` 复测；启动页在 30 秒后显示已等待时间、可能原因与日志目录（核心 `startup-hint.mjs`，0.2.9）；DSH 不提供插件加载进度，显示具体插件并允许跳过仍待上游。

### iWAN 代理模式下模型请求被强制直连（议题 #10，桌面启动仍失败）

2026-10-07 报告人复核 0.2.7 Linux：终端启动 `systemProxy:true` 可用；文件管理器启动 `systemProxy:false`，仍直连失败。推测代理只设在 `.bashrc` 等交互式 shell 配置，桌面启动时 Chromium `resolveProxy` 与登录 shell 读取都拿不到，GNOME 系统代理也未开。0.2.8 起 AppImage 多从桌面启动，影响面更大。已请报告人提供 `env | grep -i proxy`、`gsettings get org.gnome.system.proxy mode`、发行版与 iWAN 设置方式；据此决定补读交互式 shell 代理变量，或在 README 说明手动设置 GNOME 代理。

0.2.6 在 `configuration-policy.json` 中加入 `directHosts: [".ustc.edu.cn"]`，并由核心 `dsh-electron/src/direct-hosts.mjs` 在检测到代理环境变量时把它并入 `NO_PROXY`。iWAN 的 HTTP 代理模式（如 `127.0.0.1:7890`）恰恰要求学校域名走代理，强制直连后出口不是校园网 IP，网关拒绝连接。左下角显示「校园网」，是因为网络检测在渲染层发出、走系统代理，模型请求则从宿主发出。修法：只有代理指向非 iWAN 的上游时才对学校域名直连，或改为直连失败时回退到代理；同时让网络检测和模型请求走同一条路径，避免指示灯误报。和 0.4.2 合并时一并处理 `native-desktop.mjs` 的冲突。

### 卡巴斯基报 `PDM:Trojan.Win32.Generic`（待申诉）与 SmartScreen

卡巴斯基免费版在运行 `TokenWorks-0.2.8-windows-x64-setup.exe` 时按行为检测拦截，终止安装并回滚改动。`PDM:` 为行为启发式，判断为误报（新签名、无信誉，安装时解压大量可执行文件并结束旧进程）。待办：负责人向卡巴斯基提交误报；README 安装说明已补排除项做法与扫描期间桌面无响应的说明；检查安装器结束旧进程的方式，避免强制结束触发行为检测。同期另有学生在 SmartScreen「仍要运行」后资源管理器长时间无响应，疑为扫描新安装包，待确认。

SmartScreen：2026-10-09 向微软提交 `eduwork-electron.exe` 误报申诉，微软答复（2026-10-12）不是恶意判定，只是证书与程序尚无信誉；信誉随下载与安装量积累，并归属签名证书，后续版本沿用。保持同一证书签名，续期或换证书前确认对信誉的影响；不再就 SmartScreen 申诉。

### Mac 启动时钥匙串要求输入密码（挂起）

学生反馈启动时 macOS 询问是否允许访问钥匙串中的「Safe Storage」项目并要求登录密码。该项目保存加密 `credentials.encrypted` 的密钥（`product.mjs` 中的 `safeStorage`），项目名取自 `app.setName(产品名)`。正式版签名一致（`cn.edu.ustc.tokenworks`、团队 `U3B3SL8D37`），正常安装、首次启动与升级都不应弹窗；只弹一次通常是项目由签名不同的构建（如 dev 包）创建、迁移过钥匙串或钥匙串被锁，点「始终允许」即可。点了「始终允许」仍每次弹窗才是缺陷，届时请报告人运行 `codesign --verify --deep --strict` 检查签名（排查 Sparkle 增量更新是否破坏签名）。2026-10-10 负责人决定挂起；dev 包今后不再发给用户测试，dev 与正式版是否共用项目名不再追查。

### Mac Studio 视频渲染缓存落入应用包（等待上游处理）

PR #73 的验收记录另报告了渲染后签名复检失败；该 PR 没有修复缓存位置。核对 0.2.4 正式包：Remotion 默认启用文件系统缓存，模板入口位于应用包内，按其切换工作目录后的 Webpack 默认配置计算，缓存目录也位于 `.app` 内。尚未在正式安装的应用中执行渲染并复检签名。负责人于 2026-10-04 决定等待上游处理，本地暂不自行修复；待上游修复后评估接入，并在实机验证缓存位置、签名、实际渲染及后续更新。不能因集成 #73 将此问题标为完成。

### Mac 构建退出检查期限（再出现时记录报错原文）

0.2.5 构建运行时与两项 GUI 启动检查通过后，在关闭测试应用时失败：验收脚本只等待 10 秒，而 Host 自身有 10 秒退出等待。复测约 10.2 秒退出，应用退出码为 0。临时验收脚本改为 30 秒后重跑通过，完成 DMG 验证，再由负责人签名、公证并上传；未改写正式标签或包内源码。永久修正退出检查期限仍待后续构建工具修改；尚未确认 Host 为何用满其退出等待，不能据此宣称 Host 全部资源已正常优雅清理。

2026-10-05 复核：Windows、macOS 发布验收与 Alpha GUI 验收脚本等待应用退出均为 15 秒（自 2026-09-27 `b56248f` 起），关闭脚本自身 30 秒，代码中没有上文所述的 10 秒等待；按 15 秒，约 10.2 秒退出本应通过，当时失败的可能是另一处等待。没有 0.2.5 构建的原始报错，暂不修改；下次 Mac 构建再出现时记录报错原文后定位。

### 登录刷新失败的其他错误

0.2.10 起 bootstrap 收到 401 会退出登录并回到登录页（`NO_ADAPTER` 已改为「学校模型配置尚未获取」提示）。仍待办：认证服务器返回 `invalid_grant` 以外的刷新错误时也应提示重新登录。

## 已修复、等待实机复核

以下问题已修复并随正式版发布，两周以上没有新的同类反馈。出现同类报告时按“验收要点”复核；连续两个正式版无反馈即删除对应行。

| 问题 | 修复版本 | 验收要点 |
| --- | --- | --- |
| 首启「暂时无法连接配置服务」「此内容版本未通过启动检查」 | 0.2.10 | 失败页显示细分原因与日志目录，首次安装失败可重试。10-17 起上报仍有 `publisher-content/timeout`、`UND_ERR_CONNECT_TIMEOUT` 约 25 次（0.2.104–0.2.106），属网络问题，看失败页是否给出原因 |
| Windows 更新后启动健康检查超时；`previous update backup requires recovery` | 0.2.5、0.2.102 | Windows CI 跑通 `TestUpdateRetryRetainsIncompleteBackupAndContinues`。10-17 起仍有 `health-failed`（0.2.104）、`apply-failed`（0.2.106 一台反复失败并回滚）和 `update-service/EPERM`（0.2.105–0.2.106，5 台） |

10-31 删除了 0.2.4–0.2.12 的其余各行：GitLab、用户群与上报在 0.2.105、0.2.106 两个正式版期间都没有同类反馈。

## 已知情况（接受现状）

- **Windows 差异包约 200 MB**：0.2.7 → 0.2.8 的 Windows 差异包 210 MB（完整包 765 MB），0.2.6 → 0.2.7 只有 7.4 MB。差异包按整文件比较（`dsh-desktop/internal/updater/delta.go` 的 `CreateDeltaZIP`），变化的文件整份放入；0.2.8 起每版重新签名，Authenticode 时间戳使约 200 MB 的 `eduwork-electron.exe` 每版都变化，因此以后每个 Windows 差异包都在 200 MB 以上。Mac 由 Sparkle 二进制差分，不受影响。2026-10-10 负责人决定接受现状；若将来要缩小，需要对大文件改做二进制差分并先发版更新客户端更新器。
- **启动时 Windows 蓝屏（360 驱动）**：即「首启报此内容版本未通过启动检查」的同一位用户（装有 360）：每次运行软件电脑即蓝屏，关闭 360 后正常。用户态程序不能直接造成蓝屏，判断为 360 防护驱动在拦截启动时的多进程与大量文件读写时出错；此前 `.eduwork-desktop-home.json` 被写成全 0 也应是蓝屏断电所致。代码无需修改。README 已说明（0.2.10）：更新 360 并把安装目录与 `%LOCALAPPDATA%\tokenworks-electron` 加入信任区，仍蓝屏则使用时退出 360。若再有报告，取 `C:\Windows\Minidump` 的 `.dmp` 确认驱动名；若出现非 360 用户蓝屏，再考虑提供「关闭硬件加速」设置（`--disable-gpu` 未在本产品实测）。

## 功能与规划

长期方向见 [路线图](planning/ROADMAP.md)。

### 用户需求（GitLab 议题）

10-31 仍开着的：#10 iWAN 代理（见上文）、#21 工作区排序、#24 默认工作区位置、#25 文件栏编辑、#28 代码块字号、#34 科研技能（见社区插件调研）、#38（随 0.2.107 修复，发版后关闭）。


### 远程访问

**2026-11-29**：`dsh-remote-access` 已从仓库和安装包删除，手机远程改由第一方插件 `tokenworks-remote`（设计见 [MOBILE-BRIDGE.md](planning/MOBILE-BRIDGE.md)）。下面是当时的评估记录。

2026-10-05 负责人把第三方 `@linxin666/dsh-remote-web-ui` 降为低优先级，远程使用先由微信入口（`/wechat`）覆盖。2026-10 ECNU 公版加入远程访问插件与自托管中继（#192、#205–#207），作为 0.2.105 主题评估：重点看鉴权、监听地址、能否执行工具与中继部署，按 [THIRD_PARTY_PLUGINS.md](THIRD_PARTY_PLUGINS.md) 的审核方式处理。

**10-25 初评（核心 `5ebc25a` 合并上游后随包，词元工坊在 `distribution.json` 中停用 `eduwork-remote-access`）**：
- 结构：电脑端插件只主动连出到中继（不在本机开端口）；中继是独立 Node 服务（`eduwork-remote-relay`），需部署在公网 HTTPS 上，只转发密文。
- 鉴权：设备配对用一次性链接（10 分钟）+ 两端核对 6 位码 + 电脑端确认；设备私钥不可导出，每次连接签名，可随时移除。中继准入可用接入密钥，或机构 OIDC（`RELAY_OIDC_ISSUER` + 桌面 client ID，ID Token 由 dsh-oidc 的 `identityToken` 提供）。
- 能做什么：接口白名单（`src/gate/gate.ts`），远端不能改设置、凭据、插件、工作区，不能直接调终端；但**经 Agent 发起的任务仍可执行命令**，沿用会话权限与审批。手机上能审批，等于手机可以批准在电脑上运行命令。
- 主要风险：中继网页由部署方提供，中继被篡改即可在手机端诱导批准；中继须独立域名，不能与 id.ustc.edu.cn 等站点同源；手机丢失需靠电脑端移除设备。
- 与旧方案的关系：取代 `@linxin666/dsh-remote-web-ui`（本机开网页服务、风险更大），也覆盖「网页版」讨论中的远程使用需求，且不需要在本机开端口；微信入口继续保留。
- 若要开放，需要：(1) 学校独立域名部署中继（建议 `remote.` 类子域，HTTPS + WebSocket 反代，限速与 `RELAY_CLIENT_IP_HEADER`）；(2) 在统一身份认证登记中继用的 client ID 或复用桌面 client ID，确认 issuer `id.ustc.edu.cn/oidc`；(3) 发行版预置 `organization: { relay, oidcProfileId }`，设置页只留「允许远程访问」；(4) 默认关闭，教程写明「手机审批 = 在电脑上执行」；(5) 按 THIRD_PARTY_PLUGINS 做审核（gate 白名单、协议、中继代码），Windows/macOS 实测配对、断线重连、移除设备。

### 网页版（Web UI）：暂不做

2026-10-05 有 Linux 同学建议提供网页版（浏览器访问，兼容各桌面系统，适合 SSH）。负责人决定暂不做，理由：

- **目标用户不同**：词元工坊面向下载安装、学校账号登录即可使用的师生；需要 SSH 或服务器部署的多为有开发能力的同学，可直接使用官方 DSH。
- **代价高**：访问认证、学校账号登录回调、无系统密钥环时的凭据保存、远程访问边界、更新与签名配置都需重新设计并长期维护；EduWork 虽有网页版打包脚本（`assemble-eduwork-web.ps1`），词元工坊从未用其打包或验收。
- **安全风险大**：网页服务配错监听地址或缺少认证，就等于把以用户身份执行工具（读写文件、运行命令）的能力暴露到网络，不适合由开箱即用产品交给用户把关。

Linux 桌面问题（托盘、Dock、密钥环）继续在客户端内修复。远程接入讨论与第 2 项 `dsh-remote-web-ui` 评估同属此类，一并降为低优先级。

### 向公版 EduWork 提 PR

2026-10-26 对照公版 main（`bfdae5cf`，已含 0.4.9）逐项审查核心 `eduwork-core-027`，负责人决定解除暂缓，按下列顺序提交。每个 PR 基于公版 main 单独建分支，刷新 `source-receipt.json`（保留 createdAt），测试与注释不出现本校名称、路径和 TokenWorks issue 编号。

已合并：#87–#92、#98–#101、#107、#108、#148、#165。#233 已合并。10-31 开着 16 个：#109、#234–#245、#252（使用教程与新手引导）、#258（桌宠 `facing`）、#259（Office 技能不启动桌面应用），都可直接合并；#234 等 JJasonSun 复核。待合并：[#109](https://github.com/ECNU/EduWork/pull/109) 凭据保险箱无法解密时继续启动（10-08 已有实测建议合并，需基于新 main 整理后催办）。

**甲：公版明确需要（按顺序）**
1. #109 整理并催办：2026-10-26 已基于公版 main `bfdae5cf` 重做（解决 `product.mjs` 冲突，测试 256 通过），已强推并留言催办（10-26）。
2. PR-A「应用」菜单「使用教程」入口（`2217c323`，46 行）——已提交 [#233](https://github.com/ECNU/EduWork/pull/233)（2026-10-26）：探测 `/eduwork-user-guide/` 才显示，无路由的版本无变化。
3. 在线更新可靠性（合一个 PR）——已提交 [#234](https://github.com/ECNU/EduWork/pull/234)（公版无更新日志与启动诊断模块，去掉日志调用，「连不上不回滚」改写进 `startup-failure.mjs` 与 `showDesktopFailure`；Windows 测试由 PR 的 windows-extractor 检查运行；首轮失败两项均为移植遗漏：保留备份测试仍断言 update-trace、缺 `a6ba8519` 的可调超时，已补提交待推送）：`fe26f2c9` 配置服务连不上不回滚、回滚遇占用重试；`dd793213` 中断后保留备份；`057a7046` ACL 写入被拒不中止；`2e7c1e0e` 健康标记替换重试；`6c92e0f1` 安装器重命名等待 90 秒（报错文案写死「词元工坊」，须改为产品名）。提交前在 Windows 构建机实跑回滚测试。
4. `prompt_cache_key` 不发给非 OpenAI 端点（`56b18ae2`、`00bb3bf1`）——已提交 [#235](https://github.com/ECNU/EduWork/pull/235)（补丁支持 rc.2/rc.3，原版 rc.3 包哈希核对一致）。
5. 安全（拆成两个 PR，本地分支已整理，待推送）：`pr/browser-private-targets`（`f8c3f7eb`，审批提示合入公版 #201 的中英文 displayReason，测试内网地址登记在收据 reviewedCompatibility）；`pr/local-state-hardening`（`02726340` 去掉公版没有的窗口状态部分）。
6. PR-B 通用新手引导插件（从 `tokenworks-guide` 拆出，约 900 行，PR-A 合并后提）：带走 `serve.js`、`tour.ts` 引擎、教程面板与前 7 步通用步骤；须改为步骤与文案可由版本配置覆盖、默认首次启动播放（不再依赖 `data-tokenworks-account`）、面板标题取产品名、插件改中性名；教程正文另写公版版本（可由 `docs/USER_GUIDE.md` 生成）。PR 说明写明与 `brand-settings-native` 的 `ui-onboarding` 欢迎说明并存。本校步骤文案、教程正文与截图留在 TokenWorks。

**乙：公版需要，先去本校化或对齐后再提**：卡死提示重新加载 `13bdaef0` 与界面内存记录 `9d7040bd`；Host 崩溃不误报 stderr `484b0d15`、`603a8951`；退出 `b262f594`、`4d32aeff`、`b46b9f6b`、`fade5dea`；系统代理与 directHosts `9b97e932`（测试换 `example.edu`）；图片数量限制、损坏会话隔离、客户端入口容错 `9ca1bb93`、`b2ba9f41`、`7359ec95`；首次配置失败说明与重试 `9bfac452`、`67f6207b`、`a909e191`、`16de03ef`（先对照公版 `startup-failure.mjs`）；启动慢提示 `4dc61adf`；OIDC `41a66b29`、`85ad72f2`。骨架启动窗与 GPU 兼容 `dcf5eed4` 等与公版 #209 范围重叠：#209 已于 10-26 合并（`8faca3ae`，复用原生启动页、删除 `startup-page.mjs`、稳定退出恢复），下一步对照它确认 `dcf5eed4` 还剩哪些需要提。10-26 已把开放的 14 个 PR 全部合并 main 并刷新收据，冲突均按 main 的新结构重放；#244 的「退出期间再打开」改用 `isQuitting()`，并在重启或更新器接手时不再额外重启。

**丙：先开 issue 与维护者确认方向**：2026-10-26 对照公版 main 复核：增量更新（公版已有自己的 Windows 增量包 `stageDeltaRelease`）与静默更新主体（后台检查、下次启动安装、macOS 自动下载退出时安装）公版已具备，不再提。剩两项合为一个 issue（正文 EduWork `.git/issue-update-control.md`，待负责人发出）：已有待安装包时允许取消安装或关闭更新 `38a91e9f`；更新器分阶段诊断记录 `update-trace.jsonl`（`39bfcf26`、`fc9545fe` 中的 delta 回退原因）。维护者确认后分别提 PR，提交前在 Windows 构建机实跑。

**丁：不提**：分发模式与预设分组、学校更新前缀、模型简介等本校内容；10-13 决定不提的 OIDC 不跟随重定向、下载断点续传、Windows 安装程序与数据目录；BOM 补丁（等 DSH 修复）；微信、`/btw`、文献等社区插件同步；Linux AppImage。DSH 上游也不提。

### 社区插件调研（2026-10-28，暂缓项）

10-28 按社区插件目录（`dsh-plugin-catalog`，7406 条，npm 上 3823 个）的星数筛选，再下载 npm 包逐个审读。rewind、archive-manager、auto-continue 已随 0.2.106 内置（见上）；dsh-context 也曾锁定，10-28 dev 包试用后因问题较多移除，暂不再考虑。其余结论：

- **cc-safety-net**（2.7.0，MIT）：用 DSH 官方 `ctx.tools.guard` 在执行前拦截 `git reset --hard`、`push --force`、`rm -rf`、`curl | bash` 和读取 SSH 密钥、`.env`；正常运行不联网，联网只在拉规则包的 CLI 命令里。按宿主进程 `process.cwd()` 找项目配置，而非会话目录；拦截提示是英文；规则可能误拦作业流程，且与沙箱、权限预设重叠。先内部试用看误拦截。
- **clearai-dsh**（0.5.7，Apache-2.0）：研究用预设，「认识论循环」+ 独立评估者 + 领域本体图，不联网。概念多、上手难，评估者与续跑耗 token 明显更多。不直接作为科研模式；可做科研模式下可选的严谨子预设，或借鉴其证据分级与「结论 / 依据 / 尚未确定 / 待决策」四段式写进 `tw-research` 的规范。
- **@tt-a1i/archify-dsh**（1.0.0，Archify 3.0.1，MIT）：实为一个技能，生成经校验的交互式架构图、流程图、时序图。只在 DSH 0.1.2-rc.1 上测过；补丁含 `!!js` 表达式；校验步骤调用本机 Chrome/Chromium；有只通知的更新检查（`ARCHIFY_UPDATE_CHECK_DISABLED=1` 可关）。做法：只取技能放进 `edition/skills/`，关更新检查，先测没有 Chrome 的 Windows 机器。适合科研、教学模式。
- **@yunmiao/studymate**（2.0.3，MIT）：学习模式预设加阅读端，定大纲、生成课件、出题考核，只覆盖数学与计算机，工作区默认 `~/StudyMate`。作者自述代码臃肿正在重写，且自带预设与 `tw-study` 撞名。等重写稳定再评估，先作 `tw-study` 参考。
- **dsh-better-sidebar**（0.28.2，19 MB）：文件树、编辑器、Git 图、子代理视图；只调用 `git` 与 `wslpath`，不联网。约 40 个依赖，版本与 DSH 小版本强绑定（几周内 0.19→0.28），还依赖另一个第三方插件 `@huanlin/dsh-plugin-better-locale`。维护成本过高；「文件树展开看代码」等 DSH 原生右侧栏稳定后再议。
- **科研技能（议题 #34）**：OneSkills（26 个 `onescience-*` 技能，多数依赖 OneScience 资源库与 SCNet 超算；GitHub 标 MIT、README 写 Apache-2.0，需先问清）不整包内置，可挑 `paper-repro`、`data-analyzer`；InternScience SCP（208 个生物医药、化学技能）每个都要用户自己申请 `SCP_HUB_API_KEY` 并把数据发到书生平台，不内置，教程里介绍；Awesome-Scientific-Skills 目前只是 30 个上游仓库的子模块书单，从中挑通用、不依赖外部服务、许可干净的 5～10 个（K-Dense `claude-scientific-skills` / `scientific-writer`、`Deep-Research-skills` 等）。科研模式第一版 = 精选技能 + 文献插件 + Archify 技能 + 借鉴 clearai 的科研规范。
- 不考虑：记忆类（已有记忆插件）、境外免费搜索与看图（modsearch、free-search、vision-router 等）、远程访问与 IM 接入、插件市场、皮肤桌宠余额挂件、dsh-genui（13.5 MB，与现有可视化重叠）、dsh-web-all（24 个包，含远程与更新）。

### 会话永久删除（2026-10-28 改为随社区插件内置）

**2026-10-28 负责人改变决定**：随 0.2.106 内置社区插件 `@michengai/dsh-archive-manager` 1.1.18（核心 `7ecffc14`），由它提供归档、恢复、收藏和永久删除。永久删除前要求确认，清除会话日志、索引与缓存，可能连带附件，不动项目工作目录；插件没有关闭删除的开关。审核记录见 EduWork `third_party/dsh-archive-manager/NOTICE.md`。DSH 官方删除能力发布后，再比较两者，决定是否换回官方实现。以下为原记录。

负责人于 2026-10-03 确认：单独跟踪此需求，本项目不自行开发，也不引入社区删除插件或自行删除会话文件作为替代。当前锁定的 DSH 0.2.0-rc.2 没有官方会话永久删除入口；归档保留历史，删除工作区仅移除登记，保留目录、文件和会话日志。

等待 DSH 官方将相关能力合入并发布后，再随常规上游升级评估接入，核对运行中任务、分叉依赖、持久化记录及附件的处理规则。参考上游 [SessionPersistence.delete 提案 #3772](https://github.com/deepseek-ai/deepseek-harness/discussions/3772)；社区提案或实现分支不视为官方已支持。

## 维护

- DSH 0.2.1-alpha.1 暂不合并，等待 EduWork 上游适配后再评估。
- DSH 升级到新版本时：更新 EduWork 的 DSH 锁；复查社区插件 NOTICE 中的复查点（`/btw` 划词依赖对话区 DOM）；版本号第三位改为新的 ×100 序列；更新 README 的上游版本表。
- Node 运行时版本变化时，构建机（Windows Runner、负责人 Mac 的 nvm）同步安装对应版本。

### 构建依赖与 Runner 网络

- `config/appimage-tools.lock.json` 中 appimagetool 与 runtime 原指向 GitHub `continuous` 地址；核心 `aff7098` 改为固定的 appimagetool 1.9.1 与 runtime 20251108。0.2.9 Linux 构建（流水线 #7445）产物与 zsync 正常。
- 每次换工具版本，Linux Runner 都因无代理下载失败（0.2.9 第一次 `build:linux` 报 `other side closed`），需人工把文件按 SHA-256 命名放进 `~gitlab-runner/.cache/eduwork-download-cache/appimage/`。待办：给 Runner 配代理，或把这些工具放到学校 GitLab 软件包仓库从校内下载。
- Linux Runner 没有代理，从 GitHub 下载常断（`ECONNRESET`），0.2.8 由人工把工具放进 `~gitlab-runner/.cache/eduwork-download-cache/appimage/<sha256>` 解决；需配置代理或镜像。
- 构建时对上游源码做文本替换的适配（如 `host-quit-adaptation.mjs`）必须用上游源文件验证，不能照打包后的 `main.js` 写：esbuild 会把单引号改成双引号，0.2.9 第一次构建因此全部失败（核心 `d6872be` 修复）。
- 办公室 Windows Runner 依赖本机代理下载 whisper 等文件，代理未运行时作业直接失败（0.2.8 第一次 `build:windows`）；发版前确认代理在运行，或把这些下载放进缓存。
- appimagetool 新版把 zsync 写到工作目录，0.2.8 已让打包脚本兼容（核心 `c0d792f`）。
- `linux-appimage-updates.test.mjs` 原只在 Linux 上通过；核心 `5c9f6b6` 让测试传入 `platform: 'linux'`，各平台均可运行。

### 安全审计遗留

审计记录见 [audits/](audits/)。2026-10-05 审计的 C1（签名 Runner 隔离）已按 [代码签名](ops/CODESIGN-RUNNER.md) 只在受保护分支或标签上手动运行签名作业。仍待：宠物与 Mermaid 路由的鉴权（只读公开内容，宠物修改需作者同意），随上游或作者更新。

## 无头 Runtime（12-18 记）

第一版代码已入库：`tokenworks` 命令（`edition/runtime/cli/`）、粘贴回调登录、手机远程的私钥包装口令与 owner 口令确认、离线导入签名配置、构建与探针脚本、Runtime 自己的签名更新源。以下事项尚未完成：

- [ ] **P0 真机核验**：在锁定提交上构建 dsh 树，确认 profile 名 `tokenworks` 下三处门控的取值、校园插件随包激活、无桌面外壳时能启动。本机没有上游构建产物，`tools/Build-Runtime.sh` 与两条探针都没有跑过。
- [ ] **更新密钥与服务器**：生成 Runtime 的 Ed25519 密钥对并填进 `edition/publisher/runtime-updates.json` 的 `publicKey`；tokenworks.ustc.edu.cn 那台给 `/runtime/` 加 location，并换校验器与两个同步脚本（见 [UPDATES-SERVER.md](ops/UPDATES-SERVER.md)）。
- [ ] **首个发行**：标签流水线跑 `build:runtime:linux`，把 tarball 与 `.sha256` 传到云盘 `TokenWorks/<版本>/`，再运行 `ci/release-runtime.sh <版本>`。
- [ ] **实施计划第 17 节的取法**（未逐项确认，按推荐值实现）：Runtime 单独一对更新密钥；owner 确认用口令；无浏览器时由监督进程按健康检查确认校园配置（配置里 `confirmConfiguration: false` 可关掉）；`ui-sidebar-browser` 按「与桌面端一致」启用；没有做 `tokenworks run` 一次性任务；安装前缀 `~/.local/tokenworks`，数据目录按 XDG，状态文件 0600。
- [ ] 实施计划本身（`docs/planning/TOKENWORKS-RUNTIME.md`）按要求没有入库，代码注释里引用的就是它。
