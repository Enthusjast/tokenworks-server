# @eduwork/dsh-oidc 0.3.2

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-oidc/`（实际随包文件，行号相对该目录），审读 `lib/index.js`、`lib/oidc.js`、`lib/desktop-oidc.js`、`lib/gateway-backend.js`、`lib/gateway-protocol.js`、`lib/litellm-protocol.js`、`lib/oidc-llm-protocol.js`、`lib/model-resource-transport.js`、`lib/resources.js`、`lib/profile.js`、`lib/provider/*`、`lib/transport.js`、`lib/token-lifetime.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/callback-page.js`、`lib/client.js`、`package.json`、`cordis.patch.yml`、`docs/security-model.md`、`docs/desktop-host.md`。`lib/client.js` 是构建产物但未压成一行（6583 行）；**产品里的 `lib/client.js` 已被构建期补丁改过**：实际 `29f91b6d…` ＝ `assembly.json` 的 `oidc-identity-only-panel-v1.afterSHA256`，上游原包 `03c4e9d1…`（补丁脚本 `EduWork/scripts/patch-oidc-panel-runtime.mjs`），下面引用的是补丁后的行号。其余文件 SHA256 与 `assembly.json` 的 `publishedPackageFiles` 一致。

装配事实（`product/composition.json` 第一行 insert）：`{"id": "enterprise-oidc", "name": "@eduwork/dsh-oidc", "config": {"backend": "desktop", "allowEmptyProfiles": true, "profilePathEnv": "EDUWORK_OIDC_PROFILE"}}` —— **没有 `profiles`**，机构 Profile 只能来自环境变量指向的文件；运行时由 Host 改写（见安全表最后一行）。本包不注册任何命令、工具、子代理；只注册一个 Host 服务 `oidcAccounts`（`lib/index.js:9-13`）与若干客户端插槽。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/oidc.js:263-277` | 登录用 Code + PKCE(S256) + 一次性 state + nonce：`const verifier = base64url(randomBytes(48))`、`code_challenge = base64url(createHash('sha256').update(verifier).digest())`、`state`/`nonce` 各 32 字节随机，`this.flows.set(state, flow)` 只在内存。发现阶段强制要求 `code_challenge_methods_supported` 含 `S256`（`:235-237`），不支持的提供方直接拒绝 | 无需修改 |
| 说明 | `lib/oidc.js:290-296`、`:312-321` | 回调只按 `state` 取 flow，取完立即 `this.flows.delete(state)`；过期 10 分钟即拒（`:293`）。`iss` 参数按 `authorization_response_iss_parameter_supported` 校验，重复 `iss` 也拒（`:315-319`） | 无需修改 |
| 说明 | `lib/oidc.js:360-402` | ID Token 校验完整：只接受 `alg === 'RS256'` + `kid`（`:366`）、JWKS 中 kid/kty/use/alg 唯一命中（`:369-373`）、用 `verifySignature('RSA-SHA256', …)`（`:377`）、`claims.iss !== profile.oidc.issuer` 精确比对、`aud` 必含 clientId 且多 aud 时 `azp` 必须匹配（`:380-385`）、nonce 用 `timingSafeEqual`（`:386`、`:170-174`）、`exp`/`iat`/`nbf` 带 60 s 偏差（`:390-397`）、`at_hash` 存在时校验（`:398-400`） | 无需修改 |
| 说明 | `lib/oidc.js:234`、`:48-58`；`lib/transport.js:3-5` | 发现文档的 `issuer` 必须与配置的 issuer 完全相等；authorization/token/userinfo/jwks/revocation 端点只接受 HTTPS（`allowInsecureDevelopment=true` 才允许 HTTP），且拒绝 userinfo/query/fragment | 无需修改 |
| 说明 | `lib/desktop-oidc.js:117-131` | 桌面回调只监听 `127.0.0.1`（`:55` `server.listen({ host: '127.0.0.1', port: this.port, exclusive: true })`，默认 `callbackPort ?? 0` 随机端口），且逐项校验：`request.method !== 'GET'`、`request.headers.host` 与回调 origin 一致（防 DNS rebinding）、`headers.origin`、`requested.pathname`、`state` 单值且等于本次 attempt 的 `oauthState`、`attempt.state === 'pending' && !attempt.consumed`；不满足只回 400 页面，不消费合法状态。`requestTimeout`/`headersTimeout` 10 s、`maxHeadersCount` 32（`:48-50`） | 无需修改 |
| 说明 | `lib/oidc.js:433-452` | Token 只经 Host 凭据服务落盘：`this.ctx.credentials.set(sessionRef(profile), JSON.stringify(session))`，写入队列按 epoch 串行，登出后在途写入被 `oidc_login_cancelled` 拒绝（`:438`）。本产品把 `credentials` 换成了系统保险库：`EduWork/dsh-host/product-profile.mjs:185` `{ id: 'credentials', disabled: true }` + `:188` 插入 `@chatecnu-work/dsh-credentials-native`（`lib/index.js:29-49` 走 `desktopBoundary` 原生桥）。随包的 `@deepseek-ai/dsh-credentials-local` 是明文 YAML（`lib/index.js:104` 拒绝组/其他位可读，`:554`/`:565` 写 `0o700`/`0o600`），本产品不启用 | 无需修改；说明文档里不要写成「系统钥匙串以外的文件明文」 |
| 说明 | `lib/index.js:112-127`、`:181-189`；`lib/typert.host.js:19-40` | `authorizedFetch`、`modelResourceFetch`、`identityToken`、`modelAuthorization` **不在** `Remote()` 名单，也不在 TYPERT invocations 里，因此不经 renderer RPC 暴露；只有 18 个方法带 zod 参数 schema（`profileID` ≤64、`loginID` 32 位 base64url、`options` 严格空对象等）。`identityToken` 只给 Host 侧用（本校 `@ustc/tokenworks-mail-defaults` 从它取邮箱） | 无需修改 |
| 说明 | `lib/gateway-backend.js:343-357` | 网关模式下 `authorizedFetch` 只允许两类目标：`descriptor.baseURL` 同源的 `/v1/**` 或 userinfo 端点，以及 Host 显式给出的单个 issuer POST 路径（正则 `^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$` 且必须等于 `issuer.origin + servicePath`）；`redirect: 'error'`、默认 20 s 超时、`target.username/password/hash` 一律拒绝 | 无需修改 |
| 说明 | `lib/oidc.js:592-615`；`lib/gateway-backend.js:447-471` | 登出：epoch+1 使在途写入/刷新失效（`oidc.js:594-597`）、取消 pending 登录与在途模型请求、清凭据、清 flow、再尽力撤销 refresh token（撤销失败只 `logger.warn`，本地已失效）。桌面登录失败会回滚旧凭据（`lib/desktop-oidc.js:174-188`） | 无需修改 |
| 说明 | `lib/oidc.js:301-303`、`lib/desktop-oidc.js:138`、`:171-173`、`lib/gateway-backend.js:444`、`:468` | 日志只写错误码/固定句子，例如 `this.ctx.logger.warn('OIDC callback failed', { code: cause?.code ?? 'oidc_callback_failed' })`，不写 token、code、state。全包 `grep` 无 `console.*`（客户端仅 `lib/client.js:6564` 的初始化失败 `console.error`，内容为 RPC 错误对象） | 无需修改 |
| 说明 | 全包（`grep child_process\|spawn\|execFile\|eval(` 为空） | 无子进程、无 `eval`、无远程代码、无自动更新、无 `npm install`。客户端只 `require("react")`/`require("react-dom")`，无 `fetch`、无 `localStorage/sessionStorage`、无 `innerHTML/dangerouslySetInnerHTML`；唯一的 `new Function("")` 在打包进来的 rolldown runtime（`lib/client.js:438`），不接收外部字符串 | 无需修改 |
| 说明 | `lib/client.js:6321-6324`、`:6144-6157`；`lib/profile.js:111-117` | 唯一外链是 `brand.supportURL`，`target: "_blank"` + `rel: "noopener noreferrer"`；品牌 logo 只接受 HTTPS 或 `data:image/(png\|webp);base64,`（长度 ≤128 KiB），`ProductMark` 用 `referrerPolicy: "no-referrer"` | 无需修改 |
| 说明 | `lib/index.js:17` | `allowEmptyProfiles: true` 时 profile 为空**不报错**，插件静默启动、设置里没有任何机构入口。这是产品装配值，缺 Profile 时表现为「登录入口消失」而不是错误提示 | 保持；但建议在空 profile 时给一次可见提示（属界面侧，见下） |
| 低 | `lib/profile.js:345-358` | 启动时按环境变量读 Profile 文件：`const profilePath = environment[pathEnv] \|\| (pathEnv === 'EDUWORK_OIDC_PROFILE' ? environment.DSH_OIDC_ENTERPRISE_PROFILE : undefined)`，随后 `JSON.parse(readFileSync(profilePath, 'utf8'))`。路径来自环境（部署方/本机），**不来自模型或 renderer**；但没有属主、权限、大小检查，也不做 realpath 限定。注意第 353 行的硬编码回退 `DSH_OIDC_ENTERPRISE_PROFILE` 无法通过配置关掉 | 只从发行方固定路径读取，或校验文件属主与 `0600`；无法关掉回退变量的话至少在文档里写明 |
| 低 | `lib/oidc.js:37-43` | 失败信息把服务端返回的 `value.error` 原样拼进 message：`` `${stage}: ${detail}` ``，最终显示在设置页 `role="alert"` 里（`lib/client.js:6333-6339`）。React 会转义、无注入，但会把不可信的英文原文（含域名/状态码）展示给用户 | 映射成固定中文句子，只把 code 留作日志 |
| 低 | `lib/oidc.js:612` | 撤销失败时把整个 Error 交给日志：`this.ctx.logger.warn(cause instanceof Error ? cause : new Error(String(cause)))`。fetch 的错误对象可能带 URL/状态，未见 token | 只记 `code`/`status` |
| 低 | `lib/oidc.js:367` | 每次校验 ID Token 都重新拉 JWKS（`fetch(discovery.jwksURI, …)`，20 s 超时、1 MiB 上限），没有缓存和 kid 轮换处理：登录/刷新各多一次网络往返，JWKS 端点抖动会让刷新失败 | 按 `cache-control` 缓存 JWKS，kid 找不到时再刷新一次 |
| 待确认 | `lib/desktop-oidc.js:125` | state 用 `!==` 字符串比较（其余比较用 `timingSafeEqual`）。值是 32 字节随机、只在本机 loopback 上比较，风险可忽略，但口径上不统一 | 统一用 `equalText`，成本为零 |
| 待确认 | `product/composition.json` vs `EduWork/dsh-host/product-profile.mjs:84-88`、`:168` | 装配值（无 `profiles`、`profilePathEnv: EDUWORK_OIDC_PROFILE`）只是基线：Host 在用户配置里有 `organizations` 时会覆盖成 `profiles + allowEmptyProfiles + manageProductBrand:false + configFile: user.source`，且没有 CLI 级 enterprise profile 时把 `profilePathEnv` 指到 `EDUWORK_NO_IMPLICIT_ENTERPRISE_PROFILE`（等于禁用环境变量读文件）。`TokenWorks/content/configuration.json` 里确有 `organizations`（issuer `https://id.ustc.edu.cn/oidc`，`clientId` 仍是占位符，未写具体值）。**未运行应用，未确认最终生效的是哪一组合**；若走 `configFile` 只读模式，`activate/configure/addCustom/...` 全部抛「由配置文件管理」（`lib/index.js:77`），设置里只剩登录 | 出包后在开发包里确认 dsh-oidc 实际配置与设置页文案一致 |

看过的文件：`lib/index.js`、`lib/oidc.js`、`lib/desktop-oidc.js`、`lib/gateway-backend.js`、`lib/gateway-protocol.js`、`lib/litellm-protocol.js`、`lib/oidc-llm-protocol.js`、`lib/model-resource-transport.js`、`lib/resources.js`、`lib/profile.js`、`lib/provider/core.js`、`lib/provider/index.js`、`lib/provider/transforms.js`、`lib/provider/transform-adapter.js`、`lib/provider/authorization-scope.js`、`lib/transport.js`、`lib/token-lifetime.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/callback-page.js`、`lib/client.js`、`package.json`、`cordis.patch.yml`、`docs/security-model.md`、`docs/desktop-host.md`、`README.md`，以及装配侧 `product/composition.json`、`product/assembly.json`（`runtimePatches`、`publishedPackageFiles`）、`EduWork/scripts/patch-oidc-panel-runtime.mjs`、`EduWork/dsh-host/product-profile.mjs`、`TokenWorks/content/configuration.json`、`@deepseek-ai/dsh-credentials-local/lib/index.js`、`@chatecnu-work/dsh-credentials-native/lib/index.js`。

## 界面一致性

**上游包，需 fork 或构建期补丁**：页面全部自绘。`grep -c "dsh-client-ui-primitives" lib/client.js` 为 **0**，按钮、下拉、对话框、菜单都是 `h("button", {…})`/`<select>`/手写 overlay。已有的补丁只修了「纯身份 Profile 显示一堆『未声明』」和关闭按钮样式（`EduWork/scripts/patch-oidc-panel-runtime.mjs`）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:5013-5021`、`:6131-6138`；`:6306-6344`、`:6417-6426` | 自绘按钮（`buttonStyle`/`button` 常量）与 `<select>`（`:6289-6295`），全文件无 primitives 引用 | 一律用 `Button`/`Input`/`Switch`/`Select`/`Modal` | 上游包改不了时由本校插件接管页面，或构建期补丁替换控件 |
| `lib/client.js:5087`、`:6167`、`:6261`、`:6362` | 写死 `color: "white"`（品牌色按钮上的文字），主色来自 `profile.brand.primaryColor`，深浅色不区分 | 只用 `--dsw-alias-*`；深浅色都要成立 | 品牌色按钮改用 `--dsw-alias-label-primary-inverted`；品牌色为浅色时当前实现对比度不足 |
| `lib/client.js:5008-5012`、`:6130-6137` | 兜底值全是浅色：`var(--dsw-alias-label-primary, #231a17)`、`border-l2, #e8d9d2`、`bg-layer-1, #fff` | 同上 | 兜底值可留，但需在深色主题下逐项核对 |
| `lib/client.js:6192-6198` | `installBrand` 把 `brand.primaryColor` 同时写进 light/dark 两套 token（`pair(brand.primaryColor, brand.primaryColor)`） | 深色下也要可读 | 深色给一个提亮版本，或只在 light 覆盖 |
| `lib/client.js:6268-6270` | 账号设置行 `padding: "16px 0"` + `borderBottom: 1px solid ${border}` | 上下 16px（已满足）、底部 `.5px`、最后一行不画线 | 线宽改 `.5px`；最后一行去线 |
| `lib/client.js:6399-6402`、`:6410`；`:6340-6343`、`:6441`、`:6472` | 登录模态标题 20px、正文 13px、说明 11px；侧栏账号状态 10px（`:6470-6472`） | 标题 `14px/20px`、说明 `12px/18px` | 模态标题按 `Modal` 规范；10/11px 统一到 12px |
| `lib/client.js:6366-6391` | 首次启动用全屏遮罩（`position: fixed; zIndex: 1e4; background: rgba(28,24,23,.32); backdropFilter: blur(4px)`）弹出登录对话框，盖住整个界面 | 弹窗用 `Modal`，不应自造遮罩层级 | 换成 `Modal`；若本校已有登录页（`@ustc/tokenworks-bootstrap`），这里应只留设置入口，避免两个登录入口 |
| `lib/client.js:5022-5045` | 管理卡片自造 `panelStyle`/`cardStyle`（`width: min(760px, …)`、`borderRadius: 16`、`padding: 22`、`fontFamily: system-ui`） | 设置页不画大标题/大卡片，用设置行 | 同上，需接管或补丁 |
| `lib/client.js:36-56`、`:166-184`；`:45`、`:175` | 文案口径是「企业账号/企业模型/组织统一身份认证」（`account.login`: 「使用企业账号登录」），与本校「统一身份认证」不一致；`managed.title`: 「学校 / 企业服务」 | 与其它页面统一叫法 | 本校应统一为「统一身份认证登录」「学校服务」；上游包需 fork 或构建期补丁（品牌文案可从 Profile 的 `brand.login*` 覆盖，但按钮文案 `account.login` 不能） |
| `lib/callback-page.js:45` | 浏览器回调页硬编码浅色：`background:#f5f6f8;color:#20232c`、`.card{background:#fff}`，不跟随深色 | 该页是系统浏览器里的独立页，不是应用界面；但要能看 | 说明级，可不改；若要跟深色需在页面里加 `prefers-color-scheme` |
| `lib/client.js:6333-6339`、`:6329` | 错误 `role="alert"`、等待 `role="status"` 已合规，但错误内容可能是英文原文（见安全表） | 12px + `state-error-primary` + `role="alert"` | 保留结构，改文案来源 |

未截图（未运行应用）。

## 本校简化

- 可预填：issuer、clientId、scopes、品牌（产品名/校名/登录标题/说明/支持地址）、Profile id 全部来自签名配置 `TokenWorks/content/configuration.json` 的 `organizations[0]`（`id: ustc`、`issuer: https://id.ustc.edu.cn/oidc`、`scopes: openid profile email offline_access`），装配层再固定 `backend: desktop`（`EduWork/dsh-host/product-profile.mjs:168`）。用户在界面上看不到任何 OIDC 字段，也不需要填。
- 可从登录信息获得：`userName`（UserInfo `name`，回退 `sub`）、`affiliation`（`lib/oidc.js:343-355`），侧栏与设置行直接显示；邮箱不由本包读，本校邮件助手经 Host-only 的 `identityToken()` 取 ID Token 里的 `email`（`@ustc/tokenworks-mail-defaults/lib/index.js:34`）。密码不进入应用（`account.description`: 「密码不会进入本应用」）。
- 用户剩余步骤：只有「点一次登录 → 在系统浏览器完成统一身份认证 → 回到应用」。没有需要手填的配置；`configFile` 只读模式下账号管理项也不出现。
- 发行侧需人工确认（不需改上游包）：① 签名内容里的 `clientId` 不能是仓库里的占位符；② 出包后确认设置/首启只有一个登录入口（本包 `settings.onboarding` 全屏模态与 `@ustc/tokenworks-bootstrap` 的登录页可能并存）；③ 深色主题下品牌色按钮的对比度。

## 结论

**修改后内置**：安全面达标（PKCE/state/nonce、签名与 issuer/aud/azp/at_hash/时间校验、桌面回调只监听 127.0.0.1 且逐项校验、Token 只进 Host 凭据服务（本产品为系统保险库）、登出清凭据并取消在途请求、token 不进日志/RPC/错误），未发现高/中风险；需要改的是界面（无 primitives、写死白色与浅色兜底、字号与遮罩、中文口径）和几个低项加固（Profile 文件读取校验、错误文案去服务端原文、JWKS 缓存）。

## 2026-12-13 复查（并入 EduWork d507b4be，含 #248 的 accountIdentity）

- 记录令牌授权范围（RFC 6749），增加 `accountIdentity`、`accountAuthorization`、`accountUserInfo` 三个方法，都只在 Host 的 `oidcAccounts` 服务上，不进 Remote 和 Typert（测试断言），网页客户端和渲染进程调不到。返回值不含令牌和原始声明，只有 accountID 摘要、sub、scopes 和校验过的用户名。
- **没有并入**：上游 `accountUserInfo` 依赖 #248 的 `serviceReadAllowed`，允许受信任 Host 代码把用户 Bearer 令牌发到任意 HTTPS 地址。本仓只向发现文档里的 `userInfoEndpoint` 发送，并有测试确认 `authorizedFetch` 没有因此放宽。
- **与上游不同**：令牌响应的 `scope` 格式不合法时上游让登录失败，本仓改为记为未知、照常登录，避免学校 IdP 的格式差异挡住所有人。
- 测试 162 → 177 全过（1 条原有跳过）。
