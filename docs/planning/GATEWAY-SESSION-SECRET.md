# 本机网关的会话密钥：智能体可冒充负责人

2026-11-29。来源：tokenworks-mobile `docs/notes/2026-11-29-trust-chain-review.md` 的「高 0」。涉及密钥和认证，负责人 2026-11-29 确认按第 4 节的建议实现；实现见第 6 节。

## 1. 问题

桌面里的 DSH Host 在 `127.0.0.1` 的随机端口上开 Web 网关（`apps/desktop-host/src/index.ts:135`），桌面窗口用启动令牌换 cookie 后以 owner 身份连接。网关认 cookie 的依据只有一个 HMAC 密钥：

- 密钥是 `client-connection/browser-session` 这条凭据（DSH rc.5 `packages/client/connection/src/browser-auth.ts:14,182-199`），首次启动生成后**长期不变**，存在 `$DSH_HOME/.credentials.yaml`（`dsh-credentials-local`，0600 明文 YAML）。
- 任何用这把密钥签的 `v1` cookie 都被当作浏览器会话，分到共享的 owner Peer（`rpc-host.ts:129-136`）；这个 Peer 的 `interactions` 默认是 `answer`（`peer.ts:40`），能回答审批和提问。
- bash 沙箱只限制写，读文件和网络都不限（`packages/shell/bash-sandbox/README.zh.md`「模式只约束文件影响——网络仍不受限制」）。端口也不用猜：`DSH_WEB_URL` 作为 bash 变量直接给了命令（`packages/bundle/web-app/src/index.ts:212-214`）。

所以一条只读、不需要审批的命令（`cat` 加 `curl`，或一段 node/python）就能：读密钥 → 伪造 owner cookie → 调网关上的任何 owner 方法，包括回答自己发起的审批（越过沙箱），以及手机远程插件的 `decideEnrollment`（信任一台手机）、`setWorkspaceOpen`、`setChannel`（`edition/plugins/tokenworks-remote/lib/index.js:230`）。与「高 1」（被信任的手机能批准越权）叠加后，可以把一台攻击者的手机加进信任列表。不装手机 App 的用户也受影响（回答自己的审批）。

## 2. 复现（2026-11-29，已证实）

- Host：本机已装 0.2.205 自带的运行时（DSH 0.2.2-rc.5，与锁定的 `9c2670d3` 相同），`dsh web --no-open --host 127.0.0.1 --port 0`，`DSH_HOME` 指向会话临时目录。没有读本机真实的凭据文件，没有登录，没有连学校平台。
- 攻击脚本只做两件事：读临时 home 的 `.credentials.yaml` 取出密钥；按 `browser-auth.ts` 的格式签一个 `v1` cookie（`authority` 为 `127.0.0.1:<端口>`，有效期 1 小时）。

| 请求 | 不带 cookie | 带伪造 cookie |
| --- | --- | --- |
| `GET /`（界面首页） | 401 | **200** |
| `POST /api/session/list`（owner RPC） | 401 | **200，`{"ok":true,"value":{"items":[]}}`** |

结论：高 0 成立。没有在完整桌面里复现（窗口外壳不参与网关认证，Host 和 Connection 代码与 `dsh web` 同一份）；「回答审批」和远程插件三个方法走同一个 owner Peer（WebSocket `remote.mux` 的准入也是 `admit()`），按代码确认，没有逐个实测。

附带确认：桌面外壳不把 cookie 存进 Electron 的 cookie 库（补丁说明「no Electron session stores it」，每次 Host 启动都清掉旧版留下的 `dsh-auth-*`），所以 cookie 本身不会从磁盘泄露；泄露点只有这把密钥。

## 3. 选项

### (a) 原生凭据库替换 `dsh-credentials-local`

把整个凭据存储换成系统凭据库（macOS 钥匙串 / Windows DPAPI / Linux Secret Service，经 Electron `safeStorage`），带一次性迁移。

- 好处：同一个文件里的其他凭据（学校登录的令牌、个人模型 Key、远程访问凭据）也不再明文可读——它们现在同样能被一条只读命令拿走，只是不能用来冒充 owner。
- 问题：工作量最大，要替换官方的凭据提供方并做迁移和回退；**Windows 上 DPAPI 对同一用户的任何进程都能解密**（`CryptUnprotectData` 不验调用方），智能体的命令就是同一用户，所以在 Windows 上挡不住本问题；Linux 无密钥环时退回明文。macOS 上钥匙串条目绑定应用签名，别的程序读取会弹窗，能挡住。
- 结论：解决「凭据外泄」更合适，单独立项；不作为本问题的主修。

### (b) 网关会话密钥只放内存（推荐，主修）

`client-connection/browser-session` 不再落盘：Host 进程启动时随机生成，只存在内存里，进程退出即作废。

- 为什么可行：这把密钥持久化只是为了让 `dsh web` 的浏览器 cookie 跨重启有效。桌面每次启动 Host 都用新的启动令牌重新换 cookie（`main.ts:547-551`），cookie 只存在主进程内存里，所以对桌面没有任何功能影响。
- 改法：给 Host 的凭据服务加一层包装，`client-connection/browser-session` 这一个键的读写只进进程内存，其他键照旧交给 `dsh-credentials-local`。启动时顺手把文件里旧的这条记录删掉（以前的密钥已经暴露，留着没有用）。具体挂在哪里（`deepseek.patch` 里的 desktop-host，或一个先于 Connection 激活的本仓插件）实现时选改动最小、升级最好挪的一处。
- ~~同时把 `cookieMaxAgeDays` 设为 1~~：实现时发现桌面主进程拿到 cookie 后不会重新换取（`main.ts` 只在 Host 启动时调 `authenticateWebHost`），应用连续开着超过 1 天就会断开，所以保持默认 30 天。密钥只在内存里以后，cookie 本来就随 Host 进程作废。
- 剩下的风险：同一用户的进程读 Host 进程内存（macOS 有加固运行时挡住；Windows/Linux 上同用户可读进程内存，需要专门工具，不再是一条 `cat`）。启动令牌只经 Node IPC 交给主进程，不在环境变量、命令行和日志里。
- 只影响桌面。`dsh web` 命令行（我们不发）照旧。

### (c) 远程插件的敏感动作要 Electron 主进程原生确认

「信任这台手机」「对工作区放开」「切换远程方式」（以及 `resetIdentity`、`clearEnrollBlock`）在执行前，插件经桌面服务的 bridge（`dsh-desktop-pet` 的 `lib/electron/bridge.mjs`，令牌只经管道 fd 4 交给 Host，智能体拿不到）请主进程弹一个原生对话框，用户点了才执行；拿不到桌面服务或用户取消就拒绝。

- 好处：纵深防御。即使网关今后又被冒充（别的漏洞、(b) 被绕过），也加不进攻击者的手机。核对码等信息直接显示在原生框里，用户在系统对话框里确认，网页界面伪造不了。
- 代价：用户多点一次（设置页确认后再出系统框；可以把设置页的确认框去掉，直接用原生框）。`dsh-desktop-pet` 要登记 localChange。
- 不覆盖「回答自己的审批」，那一项只能靠 (b)。

### (d) 上游：沙箱禁止读 DSH 数据目录

给 deepseek-harness 提 issue：`bash-sandbox` 在 `read-only` / `workspace-write` 下默认拒绝读 `$DSH_HOME` 下的凭据文件（以及 Host 自身的数据目录），并说明 `DSH_WEB_URL` 加明文持久密钥的组合问题。Issue 由负责人决定是否提交、以谁的名义提交；我只起草正文。上游修了以后 (b) 仍然保留。

## 4. 建议

先做 **(b)**（堵住冒充），同批做 **(c)**（远程插件纵深防御，和高 1 的修法相邻），**(d)** 起草 issue 交负责人，**(a)** 另立「凭据外泄」一项放进待办，并在其中写明 Windows DPAPI 的局限。

相关但不在本次范围：手机远程的包装密钥同样经 `safeStorage` 保存，Windows 上同用户进程可以解开（见 (a) 的 DPAPI 说明），记入 (a) 那一项一起评估。

## 5. 测试计划（实现时）

- (b)：单元测试覆盖包装层（这个键只进内存、其他键透传、旧记录被删）；在开发身份的桌面构建里用复现脚本验证：重启前后的伪造都失败（文件里已没有密钥），窗口正常连接、Host 重启后自动重连。
- (c)：插件测试覆盖「无桌面服务 → 拒绝」「用户取消 → 拒绝」「确认 → 执行」；真机上走一遍信任手机。

## 6. 实现（2026-11-29，分支 `fix/gateway-session-secret`）

### (b) 会话密钥只放内存

改在 `edition/desktop/deepseek.patch` 里的 `packages/client/connection`：

- Connection 配置新增 `persistentSecret`，**本校构建默认 `false`**。为 `false` 时，`BrowserAuth.create` 用按进程（`ctx.root`）保存的随机密钥，和启动令牌一样在 Connection 重载之间保持不变、进程退出即作废；同时 `deleteRecord` 删掉凭据库里旧的这条记录，删不掉只记警告，不影响启动（旧密钥已经不再被采信）。
- 为什么改默认值而不是在本仓的 cordis 补丁里设配置：DSH 的补丁对一行配置是整体替换（官方说明「Patches replace a row's config wholesale」），而 connection 这一行的 `trustedHosts` 是 `!!js ctx.webStartup.trustedHosts` 表达式，本仓生成的 JSON 补丁写不出来。本校只发桌面，`dsh web` 的 cookie 不再跨重启只影响开发测试。
- 测试：`browser-auth.host.spec.ts` 加三条（不存储且删除旧记录、旧密钥伪造的 cookie 被拒；同一进程重载保留、新进程作废；删除失败仍能启动）；`node-half.host.spec.ts` 加一条（经 Connection 插件，重启后旧 cookie 401），原有「重启后浏览器 cookie 仍有效」那条改为显式 `persistentSecret: true`。把默认值改回 `true` 时新增的 node-half 用例失败。connection 包 14 个文件 193 条全部通过，`tsc -b` 通过。

### (c) 原生确认

- `dsh-desktop-pet`：新增 `lib/electron/native-confirm.mjs`，bridge 加 `/v1/confirm`，桌面服务加 `canConfirm()`、`confirmAction()`。只认五种请求（信任手机、放开工作区、打开手机或微信远程、重置远程身份、解除接入暂停），对话框文字由主进程按种类生成，调用方只能填设备名、工作区名等数据；去掉控制字符和双向文字覆盖符；「取消」在前且是默认和 Esc 的答案；同时只弹一个。
- `tokenworks-remote`：新增 `lib/desktop-confirm.js`；`decideEnrollment(…, true)`、`setWorkspaceOpen(…, true)`、`setChannel('app' | 'wechat')`（与当前不同时）、`resetIdentity()`、`clearEnrollBlock()` 先确认，用户取消或拿不到桌面服务就以 `gateway/bad-request` 拒绝，界面显示原因。拒绝手机、关闭工作区、关闭远程、移除手机不需要确认（都是收紧权限）。开发联调（`development: true`）在没有桌面外壳时放行，供无界面的端到端测试。
- 设置页的信任卡片保持不变：点「信任」后再出系统对话框，对话框里有核对码。
- 测试：两个插件各加一个测试文件。`dsh-desktop-pet` 的 `attention-host`、`host` 两个测试文件需要 `EDUWORK_TEST_RUNTIME`，本机不设时有 5 条失败，origin/dev 上相同。

### (d)、(a)

- 上游 issue 草稿在本机 `dsh-desk/notes/upstream-prs/issue-sandbox-reads-browser-session-secret.md`。**负责人 2026-11-30 定不提**，草稿只作记录。
- (a) 记入 [BACKLOG.md](../BACKLOG.md)「凭据文件明文可读」。负责人 2026-11-30 定暂缓，后面在 holdfast 项目里和硬件绑定、密钥轮换一起做。

### 待验收

- 开发身份的桌面构建里：用复现脚本确认伪造失败；窗口正常连接，Host 重启后自动重连；真机走一遍信任手机、放开工作区、打开远程，确认系统对话框出现、取消后不生效。
