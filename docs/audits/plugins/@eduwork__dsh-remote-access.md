# @eduwork/dsh-remote-access 0.1.1（默认停用）

> 2026-11-29：该插件已从仓库和安装包删除，本报告只作历史记录。

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-remote-access/`（实际随包文件，行号相对该目录）。Host 插件 `lib/index.js`（22 275 行，含 protocol/gate/handler/pairing/relay-link/plugin 各层，`// src/…` 注释保留了源码分段）；中继服务 `lib/relay.js`（4 247 行，含 `node_modules/ws` 打包副本与 `src/relay/*`）；中继网页 `lib/web/`（`index.html`、`loader.js`、`preamble.js`、`sw.js`、`manifest.webmanifest`、`icon.*`）；`lib/client.js`（105 行，业务代码在第 104 行）、`lib/typert.js`；文档 `README.md`、`docs/PROTOCOL.md`、`docs/DEPLOYMENT.md`、`CHANGELOG.md`、`THIRD_PARTY_NOTICES.md`；配置 `cordis.patch.yml`。装配为 `{id: eduwork-remote-access, config: {enabled: false}}`——**默认停用**；下文按「若启用」审读。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 中 | `lib/index.js:6295-6303`、`:7466-7470`、`:7377-7382`；`lib/client.js:104` | **中继允许 `http://`，随之把凭据用明文 `ws://` 发出去。** `relayBase` 只排除 `userinfo/query/hash`：`if (url2.protocol !== "https:" && url2.protocol !== "http:" \|\| url2.username \|\| url2.password \|\| url2.search \|\| url2.hash) return void 0`；连接时 `url2.protocol = url2.protocol === "https:" ? "wss:" : "ws:"`；注册帧把接入密钥或 ID Token 直接放进 JSON：`control.send(JSON.stringify({t:"register", protocol:PROTOCOL, hostId, sig, ...admission.credential}))`。设置页的中继输入框只有提示没有校验：`(0,x.jsx)(ts,{label:o("relay"),hint:o("relayHint"),value:f.relay,disabled:v,type:"url",onSave:I=>D("relay",I)})`，`relayHint` 是「例如 https://remote.example.edu」。隧道内容本身有端到端加密（Noise），但**注册凭据在 ws 明文里** | 除 `127.0.0.1`/`localhost` 外强制 `https:`（`relayBase` 里拒 `http:`，或只允许 loopback 例外），并在输入框保存前校验、失败时给中文提示 |
| 中 | `lib/index.js:6952-7094`、`:7095-7103`、`:7104-7124` | **远程白名单较宽，需逐项确认与 README 承诺一致。** 允许的端点（`ALLOWED_ENDPOINTS`，`:6952-7094`）除了会话/任务/审批，还包含 `workspaceFiles/read`、`workspaceFiles/readAll`、`workspaceFiles/readBytes`、`fileReferences/list`、`calendar/*`（约 30 个）、`knowledgeStudio/*`、`localMemories/listRecords`、`settings/describe`、`credentials/describe`、`agentPresets/list\|read\|select`、**`commands/execute`**、`session/fork`。`commands/execute` 在 DSH 里的定义是「Parse and execute a known command without sending it to the model」（`@deepseek-ai/dsh-commands/lib/typert.host.js:66`），即远程设备可以直接执行本机注册的斜杠命令（如 `/memories`、`/permissions` 一类），这与 README「不能修改设置、管理账号、插件、凭据、技能、记忆或远程访问本身」的表述可能冲突。`credentials/describe` 按 DSH 描述**不返回明文**（`@deepseek-ai/dsh-api-settings-controller/lib/typert.host.js:186-189`「The value crosses the wire in this direction only: no read path returns it.」），只回元数据 | **待确认** 已注册命令清单里是否有改设置/记忆/账户的命令；建议从白名单移除 `commands/execute`，或改成「只读命令白名单」。其余端点（工作区文件读、日历、Studio、记忆列表）属 README 声明的能力，建议在界面上明示「已配对设备可读工作区文件与记忆列表」 |
| 低 | `lib/index.js:6333-6346`、`:6378-6383`；`lib/index.js:22134` | **本机身份私钥明文落盘。** `state.json` 里存 Ed25519 私钥（pkcs8 base64）与 Noise 私钥：`signing: { privateKey: base64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", signing.privateKey))), publicKey: … }`、`noise: base64url(generateKeyPair().secretKey)`；`persist` 用 `writeFile(temporary, JSON.stringify(state, null, 2)+"\n", { mode: 384 })`（0600）、目录 `mkdir(…, { mode: 448 })`（0700）。路径 `dshHomePath("plugins","dsh-remote-access","state.json")`。同机同用户进程可读；无系统保险库保护 | 把 `signing.privateKey`/`noise` 移进 DSH 凭据或系统保险库，`state.json` 只留公钥与已配对设备列表 |
| 低 | `lib/client.js:104` | 手机布局直接改宿主 DOM：`let u=document.head.appendChild(document.createElement("style")); u.textContent=Jg`、`document.documentElement.toggleAttribute(es, …)`，并用 `document.querySelector("[data-shell-overlay]")?.parentElement` 之类结构定位侧栏 | DSH 升级易碎；建议改用官方插槽/布局变量，或至少把选择器集中并加注释标明复查点 |
| 说明 | `lib/index.js:7208-7234`、`:7237-7326`、`:7287-7291` | 设备信任模型扎实：设备密钥 P-256，注册时必须 `crypto.subtle.verify(SIGNATURE, publicKey, fromBase64url(sig), concat(AUTH_CONTEXT, hash2))`（`:7220-7221`）；新设备必须先用一次性邀请（`newInvite = () => base64url(randomBytes(16))`，10 分钟过期、`#redeem` 比较后立即置空），再在电脑端核对 6 位配对码（`pairingCode` 取 SHA-256 前 4 字节 `% 1e6`，`:7227-7229`），审批超时 60 s；已知设备仍需每连接签名（`:7287-7291`） | 无需修改 |
| 说明 | `lib/relay.js:3795-3816`、`:3817-3841` | 中继侧 ID Token 校验严格：只接受 `RS256` 且必须有 `kid`（`if (alg !== "RS256" \|\| typeof kid !== "string") throw …`）、JWKS 经 `/.well-known/openid-configuration` 且要求 `discovery.issuer !== issuer` 即失败、`aud`/`azp` 必须命中 `RELAY_OIDC_CLIENT_IDS`、`claims.iss` 严格相等、`exp/iat/nbf` 有 60 s 时钟偏差；discovery 与 JWKS 请求 `redirect: "error"` + 10 s 超时；校验通过只返回 `{ subject: sub, expiresAt: exp }`，**不落 token 明文** | 无需修改 |
| 说明 | `lib/index.js:22091`、`:22243-22247`、`:22258-22268`；`lib/relay.js:4113-4116`、`:4045-4053` | 凭据存放符合自述：接入密钥在 DSH 凭据里（`var ACCESS_KEY_REF = "EDUWORK_REMOTE_ACCESS_KEY"`、`await this.dsh.credentials.resolve(ACCESS_KEY_REF)`），不写插件设置；机构模式用 `accounts.identityToken(profileID)` 现取现用（到期前自动换新，登出即停）；中继侧把接入密钥先 `sha256` 再 `timingSafeEqual` 比较（`const presented = digest(key); return this.#keys.some(known => timingSafeEqual(known, presented))`）。注册帧里 `accessKey` 与 `idToken` 互斥（`if (typeof accessKey === "string" && idToken === void 0) …`） | 无需修改 |
| 说明 | 全包（`grep -E "createServer\|listen\("` 在 `lib/index.js` 无命中） | **本插件不在本机开监听端口**：电脑主动连中继（`new WebSocket(this.#url(RELAY_PATHS.host))`、`…/accept`），手机经中继连回。中继默认监听 `127.0.0.1:8787`（`lib/relay.js:4239` `server.listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? "127.0.0.1", …)`），必须由前面的 HTTPS 反代暴露（README/docs/DEPLOYMENT.md） | 无需修改；学校部署时确认反代只暴露中继路径 |
| 说明 | `lib/relay.js:3924`、`:3945-3948`、`:4006-4022`、`:4073`、`:4118-4126` | 中继侧限制：`maxPayload: MAX_MESSAGE`（64 KB）、每主机 ≤16 连接、每账号（OIDC `sub`）≤5 台主机、注册被拒 10 次/分钟/地址、设备连接 60 次/分钟/主机；主机注册必须用自己 `RELAY_URL` 与一次性 nonce 签 Ed25519（`:4012` `verifyRegistration(hostId, this.#options.url, nonce, sig)`）；配对完成后只转发二进制帧（`if (!isBinary) { from.close(Close.protocolError, "text after pairing"); }`） | 无需修改 |
| 说明 | `lib/relay.js:4168-4206` | 中继网页有 CSP 与嵌入限制：`default-src 'self'`、`script-src 'self' 'wasm-unsafe-eval'`、`connect-src 'self' ws(s)://…`、`frame-src 'self' blob:`、`frame-ancestors ${ancestors}`（由 `RELAY_FRAME_ANCESTORS` 校验后注入，默认 `'none'`），并带 `x-content-type-options: nosniff`、`referrer-policy: no-referrer` | 无需修改 |
| 说明 | 全包（`grep -E "eval\(\|new Function\|innerHTML\|dangerouslySetInnerHTML\|child_process"`） | `lib/index.js` 与 `lib/client.js` 均无命中；`lib/web/sw.js` 用 `Response` 拼装页面（把 `<base href>` 与 `preamble.js` 注入宿主 HTML），无 `eval`/`innerHTML`。无子进程、无自动更新、不在运行时 `npm install` | 无需修改 |
| 说明 | `lib/index.js:22120-22133`、`:22213-22237`；`cordis.patch.yml:5` | 机构模式（发行版预置）：`organization: { relay, oidcProfileId }` 非空时，设置页**不显示**中继与接入密钥输入框，只显示「中继服务由“{organization}”提供，登录后即可使用」（`lib/client.js:104`）；`managed ? organization.relay : this.config.relay.get()` 决定连哪个中继，用户改不了。默认仍是 `enabled: false` | 无需修改；这正是本校可用的形态 |

看过的文件：`lib/index.js`（`src/protocol/*`、`src/gate/gate.ts`、`src/connections/*`、`src/devices/*`、`src/host/adapter.ts`、`src/relay/*`、`src/plugin.ts` 各段）、`lib/relay.js`（`src/relay/main.ts`、`id-token.ts`、`relay.ts`、`web.ts`、`limits.ts`、`protocol/*`、`node_modules/ws` 打包副本）、`lib/client.js`、`lib/typert.js`、`lib/web/index.html`、`lib/web/sw.js`、`lib/web/preamble.js`、`lib/web/loader.js`（抽查）、`cordis.patch.yml`、`package.json`、`README.md`、`docs/PROTOCOL.md`、`docs/DEPLOYMENT.md`；旁证 `@deepseek-ai/dsh-api-settings-controller/lib/typert.host.js`、`@deepseek-ai/dsh-commands/lib/typert.host.js`。

## 界面一致性

设置页在「设置 → 远程访问」（`lib/client.js:104`），内容是：允许远程访问开关、中继与接入密钥（机构模式下隐藏）、电脑名称、连接状态、添加设备（二维码 + 一次性链接 + 配对码确认）、已配对设备列表。图标用了 primitives（`require("@deepseek-ai/dsh-client-ui-primitives")` → `IconPanelLeftOutlineRegular`、`IconNewChatOutlineRegular`），其余控件自绘。zh/en 双语文案齐全，`role="status"`/`role="alert"` 都有。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:104` | 开关是原生勾选框冒充：`(0,x.jsx)("input",{type:"checkbox",role:"switch",style:{accentColor:Gt},checked:f.enabled,…})` | 用 primitives `Switch` | 上游包，需 fork 或构建期补丁 |
| `lib/client.js:104` | 行样式 `Ln={padding:"14px 0",borderBottom:\`1px solid ${ns}\`}` | 上下 16px、`.5px solid var(--dsw-alias-border-l2)` | 改 16px / 0.5px |
| `lib/client.js:104` | 页内自绘大标题：`(0,x.jsx)("h3",{style:{margin:0,fontSize:16,fontWeight:650},children:o("title")})` + 12px 介绍 | 设置页不再画大标题 | 去掉 `h3`，只留 12px 说明 |
| `lib/client.js:104` | 按钮/输入框自绘：`Wt={border:\`1px solid ${ns}\`,borderRadius:8,padding:"6px 12px",…fontSize:13}`、`bm={...Wt,borderColor:Gt,background:Gt,color:"#fff"}`、`Yg={width:"100%",maxWidth:360,…,fontSize:13}` | 用 primitives `Button`/`Input` | 上游包，需 fork 或构建期补丁；`color:"#fff"` 写死 |
| `lib/client.js:104` | 颜色 `var(--dsw-alias-label-primary, #221b18)`、`var(--dsw-alias-label-secondary, #746762)`、`var(--dsw-alias-border-l2, #e7dfda)`、`var(--dsw-alias-bg-layer-1, #fffdfb)`、`var(--chatecnu-logo-accent, var(--dsw-alias-state-business-primary, #9f2636))`、`var(--dsw-alias-state-error-primary, #a82332)` | 只用 `--dsw-alias-*` | `--chatecnu-logo-accent` 是 EduWork 品牌变量，不属 DSH 别名；兜底 hex 为浅色，需在深色下核对 |
| `lib/client.js:104` | 配对码用 24px/字重 650 + 字距 4 显示，二维码自绘 SVG（`rect fill="#fff"`、`path fill="#000"`） | 规范不覆盖二维码/配对码；二维码黑白写死可接受 | 建议把配对码展示纳入「状态与错误」的 12px 说明层级并保持对比度 |
| `lib/client.js:104` | 手机端注入 `<style>` 到 `document.head` 并给 `<html>` 加属性（见安全表）；设置页在远程设备上显示「仅可查看，请在电脑上修改」 | 界面一致性针对桌面设置页；手机适配属新界面 | 建议把这段样式迁到官方主题变量，升级 DSH 时列入复查 |

未截图（未运行应用）。

## 本校简化

- 可预填：机构模式下只需在 `edition/distribution.json` 的 `patches` 里给该插件写 `config: {enabled: false, organization: {relay: '<校内中继地址，占位符>', oidcProfileId: '<dsh-oidc 的机构 profile id>'}}`，设置页就不显示中继与接入密钥（`lib/index.js:22215-22217`、`lib/client.js:104`），登录统一身份认证即用；前提是学校自建中继（`RELAY_URL`、`RELAY_OIDC_ISSUER`、`RELAY_OIDC_CLIENT_IDS`，见 docs/DEPLOYMENT.md）并让中继的 issuer/client id 与本机 dsh-oidc 配置对齐。
- 可从登录信息获得：中继按 ID Token 的 `sub` 识别账号（每账号最多 5 台电脑），不需要单独发接入密钥；显示名/学工号不由本插件读取，只在设置页显示账号 `displayName`。
- 用户剩余步骤（若启用）：勾选「允许远程访问」→「添加设备」→ 手机扫码/打开链接 → 两边核对 6 位配对码 → 在电脑上点「允许」；之后在手机浏览器打开中继地址即可。若学校不打算提供该功能，用户侧应当是「看不到这个开关」。

## 结论

**不建议内置（保持默认停用）**：设计上（端到端加密、设备签名、一次性邀请 + 配对码、ID Token 只验 RS256 且 issuer/audience/时限齐全、接入密钥进 DSH 凭据、中继 `127.0.0.1:8787` 不对外、网关白名单默认拒绝未列接口）都到位，未发现高危；但启用后会把「从手机进入这台电脑」变成常开通道，当前还有两处需要先修：中继允许 `http://` → 注册凭据走明文 `ws://`（中）、`commands/execute` 等白名单项与「远程不能改设置/记忆」的承诺需逐项核对（中）。**停用只算「默认安全」不算「阻止启用」**：`cordis.patch.yml` 里只是配置值 `enabled: false`，插件仍随包加载、设置页仍显示、用户可自行打开；若学校不提供该能力，建议在发行版层面直接 `disabled: true` 或从 bundles 移除该入口。若要正式提供给师生，先修上述两项、把 `state.json` 里的私钥移入保险库，并在发布说明里写明信任边界（中继部署者能看到网页代码、同源站点共享配对）。
