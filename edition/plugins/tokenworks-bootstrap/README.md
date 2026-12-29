# tokenworks-bootstrap

[English](README_EN.md)

词元工坊的 bootstrap 客户端。认证与分发方式取自 Claude Desktop 的托管配置，**接口与其完全兼容**：同一个 `bootstrapUrl`、同一个 OIDC Broker、同一份 `bootstrap-config-v1` 文档，服务端不为词元工坊另做格式。

## 工作方式

官方桌面迁移版在学校配置恢复后重新加载前端；登录页按连接重新读取公共机构资料与账号状态，丢弃旧连接回包。资料和状态成功呈现后才通知校园配置服务确认启动。登录协议和网关 Key 内存生命周期不变。

```
用户在账户入口完成 dsh-oidc 纯身份登录（eduwork.jsonc 中 profileId 对应的条目）
  → ctx.oidcAccounts.authorizedFetch(profileId, bootstrapUrl)
      令牌由 dsh-oidc 持有、附加与刷新，本插件拿不到令牌本身
  → readBootstrapConfig()：取出 v1 子集，忽略 Claude 专属键
  → toProviderConfig()：补 /v1 路径，用模型目录补能力信息
  → @eduwork/dsh-oidc/provider 注册到 ctx.llm，与机构模型同一实现
  → 每次模型请求经 resolveCredential 取内存中的当前 Key
  → 到 expiresAt 或重检间隔重拉，Key 与模型列表即时替换，无需重启
```

依赖以下公共接口：

| 需要 | 使用 |
| --- | --- |
| 带登录令牌请求 bootstrap | `dsh-oidc` 的 Host 侧 `authorizedFetch()`。纯身份登录允许请求 issuer 同源地址；Broker 与 bootstrap 同在 `id.ustc.edu.cn`，无需额外配置 |
| 运行中注册模型服务并替换凭证 | `@eduwork/dsh-oidc/provider`（`0.3.0-dev.2` 已导出）的 `apply()`：`replaceConfig()` 热替换路由，`resolveCredential()` 每次请求取值 |

## 状态处理

| 情况 | 行为 |
| --- | --- |
| 拉取成功 | 注册或更新路由，按 `expiresAt` 与重检间隔中较早者再拉 |
| 未登录 | 撤下路由，等待账户变化（`oidc/accounts-changed`）后再拉 |
| 401（服务端不再认本机令牌） | 撤下路由并退出登录，界面回到登录页；重新登录后再拉 |
| 403（不在校） | 撤下路由，等待账户变化 |
| 网络或服务端错误 | 保留现有 Key 直到 `expiresAt`，按 1、2、5、10 分钟退避重试；过期后撤下 |
| 409 `llm_enrollment_required` / `llm_key_unusable` | 同上退避重试；快照 `issue` 置为 `llm-enrollment` / `llm-key-unusable`，侧栏账户按钮下方与「设置 → 模型」提示用户到大模型平台处理，成功后清除；「开通中」在同一次运行中超过 30 分钟改为可点击的「开通超时」提示。`llm-key-unusable` 同时撤下手里仍持有的旧 Key，不再拿停用 Key 调网关撞 401 |
| 模型网关报 401（个人平台 Key 无效，非本机登录令牌 401） | 错误码改为 `GATEWAY_KEY_INVALID`、不保留可能回显 Key 的原文；对话请求由 `lib/key-retry.js` 强制 `refreshFresh()` 新拉一次配置（不受 `onKeyInvalid` 60 秒冷却与旧在飞请求限制），确实换到新 Key 才重发当前步骤（每会话每步最多一次）；未换到新 Key 时按 `issue` / `lastFailure` 改写为最终提示（Key 未变、拉取失败、平台 Key 停用等），均指向 llm.ustc.edu.cn 且不建议退出重登统一身份认证 |
| 503 `llm_key_pending` / 409 `llm_no_authorized_models` | `issue` 置为 `llm-key-pending` / `llm-no-models`，窗口底部通栏和侧栏账户按钮下方说明；响应带 `Retry-After` 时前 4 次按它重试（5 秒至 10 分钟），之后不快于退避 |
| 没有任何可用配置时的其余失败（网络、5xx、限流、响应不是 JSON） | `issue` 置为 `config-unavailable`，说明模型列表为什么是空的、正在自动重试；界面在看时至多每分钟提前重取一次。已有配置在用时的临时失败不提示 |
| 文档含 v1 不支持的项（`x-api-key`、自定义请求头） | 不应用该文档，保留现有配置；没有现有配置时 `issue` 置为 `config-rejected`（读不懂的文档同样），提示更新词元工坊 |
| 路由未就绪时发起对话 | 错误码仍为 `NOT_READY`，提示按状态说明原因：未登录、正在获取、取不到（附状态码或错误码）、不在开放范围、平台开户中、平台 Key 停用 |
| 网关报图片超过模型上限（`carries N image items, above this model's limit of M`） | `lib/gateway-failures.js` 转成 `IMAGE_OFFLOAD_REQUIRED` 并给出 N−M，由内置 compaction-image-offload 把最旧的图换成文字说明后重试；上限以网关为准，配置里不写 |
| 平台推理引擎在流里报错（`stream_error: Stream error: engine …`，或 LiteLLM 包装的 `… Stream error: engine …`），以及 Responses 的 `server_error` / `internal_error` | 官方归为不重试的 `PI_AI_ERROR`；`lib/gateway-failures.js` 改成 `SERVER`，按重试策略最多重试 5 次；仍失败时补中文说明，保留原文和「提交给学校排查」 |

**Key 只在内存中。** 不写入磁盘或凭据库，每次启动登录恢复后重新获取；日志与错误信息只含状态和键名。

**会话头。** 发往学校网关的模型请求带 `x-tokenworks-session-id`，值为本机随机生成的会话 ID（不含账号信息），同一会话的请求取同一值，供网关按会话归组；没有会话 ID 的调用不带。由 `lib/gateway-route.js` 的 `withSessionHeader` 经 `PiAiAdapter` 的 `prepareHeaders` 加入。

## 配套扩展点

随包插件（如[剩余用量](../tokenworks-usage/README.md)）使用以下接口：

- 宿主运行时服务 `tokenworksBootstrap` 提供 `gatewayInfo()`：登录配置生效后返回 `{ routeId, baseURL }`，未就绪或撤下时为 `null`，供插件派生网关查询地址。当前 Key 经 `resolveCredential(routeId)` 取得，配置变化经 `subscribe` 通知。
- 客户端服务 `accountMenuEntries` 接受 `{ id, Component }`，按注册顺序渲染在账户弹窗姓名行与「设置」之间；同 `id` 再次注册时替换条目。

## 配置

| 字段 | 含义 |
| --- | --- |
| `enabled` | 是否启用 |
| `bootstrapUrl` | 与 Claude Desktop 托管键同名同义 |
| `bootstrapOidc.issuer` | 与同名托管键一致，用于对照；登录本身由 `profileId` 对应的条目完成，Client ID 随签名配置下发，不写入发行清单 |
| `profileId` | `eduwork.jsonc` 中纯身份登录条目的 `id`，默认 `ustc` |
| `routeId` / `displayName` | 模型服务的路由 ID 与显示名；发行配置中的非空 `displayName` 优先，其次是文档里的 `deploymentDisplayName` |
| `openaiPath` | OpenAI 兼容路径，默认 `/v1`（Claude 走 `/v1/messages`，本插件走 `/v1/chat/completions`） |
| `modelCatalog` | 模型 ID → `{ capabilities: { tools, reasoning, vision }, contextWindow, maxOutputTokens, reasoningEfforts?, defaultReasoningEffort?, compat? }`。兜底用：bootstrap 下发的同名字段（ai-bootstrap 的 `CLIENT_MODELS_JSON` 扩展字段）逐字段优先；两边都没有的模型按纯文本、无推理处理 |
| `allowInsecureDevelopment` | 仅本机联调时放行 HTTP |
| `gatewayHostSuffixes` | 学校下发的网关地址必须落在这些域名或其子域名内，默认 `[".ustc.edu.cn"]`；空数组不限。开发模式（上一项）不检查 |
| `campusCheckUrl` | 校园网检测地址（nginx 按来源 IP 返回 `{"campus":0\|1}`）。确认在校外时，超时、连不上的模型错误后提示连接 iWAN；左下角显示网络状态。空字符串关闭服务端提示 |
| `reportUrl` | 错误上报地址，默认 `https://id.ustc.edu.cn/ai/api/v1/report`（ai-bootstrap）。空字符串关闭整个功能，「设置 → 通用」也不显示开关 |
| `usageUrl` | 额度用量地址，默认 `https://id.ustc.edu.cn/ai/api/v1/usage`（ai-bootstrap 代查平台快照）。随包插件 tokenworks-usage 经 `fetchUsage()` 带登录令牌请求；空字符串时用量条目隐藏 |
| `quotaResetUrl` | 额度重置地址，默认 `https://id.ustc.edu.cn/ai/api/v1/quota-reset`（ai-bootstrap 校验资格后调用平台重置当日额度）。tokenworks-usage 经 `fetchQuotaResetStatus()` 查 `{url}/status`、经 `requestQuotaReset()` 发 `POST {url}`；空字符串时不显示重置按钮 |
| `modelStatusUrl` | 学校模型状态地址，默认 `https://id.ustc.edu.cn/ai/api/v1/model-status`（ai-bootstrap 每分钟从大模型公共服务平台首页取一次「正常 / 拥塞」并精简）。不带登录令牌；只在用学校模型时请求，最多每分钟一次，失败按 `Retry-After` 或 1→2→5→10 分钟退避，服务端回 404 时一小时后再看。tokenworks-models 经 `modelStatus.read()` 读取；空字符串关闭 |
| `failureUrl` | 失败排查地址，默认 `https://id.ustc.edu.cn/ai/api/v1/failure`（ai-bootstrap）。tokenworks-failure-report 经 `submitFailure()` 带登录令牌提交用户确认过的一轮失败运行，不匿名回退；空字符串时不显示提交按钮 |
| `deploymentMode` | 与 Claude Desktop 的同名托管键同义。`any`（默认）时登录页显示「使用个人模型」；`school` 时只能登录学校（Claude 的 `1p`），已选的个人模型也不再生效 |

## 个人模型

登录页登录按钮下方有一个弱化的「使用个人模型」入口（与页脚同色同字号）。点开后说明数据会直接发给用户选择的服务商、哪些学校功能不可用，确认后：

- 选择记在数据目录的 `tokenworks-personal.json`（`{"active":true}`，权限 600），登录页不再出现；
- 自动打开「设置 → 模型」，用户用官方的模型设置页填写 API Key、接口地址和模型；
- 默认模型还停在学校路由时，界面每次轮询都尝试换成第一个有模型的个人服务商；用户自己选过别的模型就不动；
- 左下角账户显示「个人模型 · 未登录学校」，不显示校园网状态和学校配置的原因提示，菜单里「登录统一身份认证」回到登录页；
- 默认模型仍是学校路由时发消息，提示去模型菜单选自己的模型；
- 还没有可用的个人模型时，底部通栏一直提示「还没有可用的模型」，按钮打开「设置 → 模型」；这次运行中第一次有了默认模型（自动设的或自己选的）时提示一次「已把 … 设为默认模型」，8 秒后消失。状态来自 `personalStatus()` 的 `model`（个人服务商的当前默认模型，没有时为 null）；
- 「设置 → 模型」底部的学校账号卡片收起，只留一行「学校账号 · 未登录」和「登录统一身份认证」（tokenworks-models），与账户菜单是同一个入口：关掉个人模型、回到登录页。三处说明都写明登录后默认换回学校模型、已加的模型和会话保留。

登录学校后（取到学校配置）自动退出个人模型，`ensureDefaultModel` 把默认换回学校模型；个人模型配置和会话都保留。远程接口是本插件 `tokenworksAccount` 的 `personalStatus()` / `setPersonal(active)`（见「界面用的远程服务」）。

## 换账号提示

数据目录不按统一身份认证账号分开：同一个系统账户下，后登录的人能看到前一个人的会话、本地记忆和设置。`lib/account-switch.js` 只做提醒和最小清理，不做隔离：

- 登录后带令牌读 OIDC UserInfo 的 `sub`，把加盐哈希记在数据目录的 `tokenworks-account.json`（权限 0600，不存学工号）。第一次记录不提示。
- 哈希与上次不同：发出事件 `tokenworks/account-switched`，并让界面挡住工作台提示一次。`dsh-wechat` 收到事件后退出微信登录，登录插件清除邮箱授权码，`dsh-mail` 把邮箱地址换成当前账号的。
- 提示有两个选择：「继续使用」记下已读；「退出登录」回到登录页，提示留到下次登录。原账号换回来时同样提示。
- UserInfo 一时取不到：隔半分钟重试，最多三次；认不出账号时不提示也不清理。
- 界面经本插件 `tokenworksAccount` 的 `accountSwitchStatus`、`dismissAccountSwitch` 读写状态。

没有处理的：会话、记忆、设置、浏览器登录态、自己添加的模型密钥都还在，也没有「清空」。多人共用电脑应各自使用独立的系统账户。

## 界面用的远程服务

本插件的宿主端另有一个远程服务 `tokenworksAccount`（`lib/account-remote.js`；宿主运行时服务 `tokenworksBootstrap` 已占用那个名字），给本插件的界面和 tokenworks-models 用：

| 方法 | 用途 |
| --- | --- |
| `reportingStatus()` / `setReporting(enabled)` | 「设置 → 通用」的错误上报开关；`available` 为 false 时部署关闭了上报 |
| `personalStatus()` / `setPersonal(active)` | 登录页「使用个人模型」、账户菜单和「设置 → 模型」的「登录统一身份认证」 |
| `accountSwitchStatus()` / `dismissAccountSwitch()` | 换账号提示的状态与「继续使用」 |

数据格式在 `lib/account-schemas.js`，经 `package.json` 的 `./typert`、`./remote` 交给 typert。界面源码 `src/client.ts` 直接引用 `lib/typert.remote-client.js` 挂载（`ctx.remote.$mount`），格式只有一份；zod 随界面打包。取配置的原因提示和组织公告仍读 tokenworks-models 的 `list()`。

这个服务没挂上、挂不上或出错时：

| 情况 | 错误上报开关 | 换账号提示 | 登录页 |
| --- | --- | --- | --- |
| 还没挂上（启动中） | 不出现 | 不出现 | 照常拦着；上次是个人模型时先空白遮住 |
| 界面挂载失败（描述不被接受等） | 不出现 | 不出现 | 立即按个人模型不可用：照常出现，不给「使用个人模型」 |
| 宿主端没加载、调用出错 | 不出现（读不到不显示成关）；保存失败提示重试 | 不出现；「继续使用」保存失败时提示留着 | 按不可用，5 秒后再读；切换失败时留在确认页并提示 |
| 一直不回话 | 不出现 | 不出现 | 5 秒后按不可用，空白遮罩撤下、露出登录页 |

模型菜单是否个人模式看 `list()` 结果里的 `personal`，与这个服务无关；读不到时按学校模式。

## 错误上报

默认开启，用户可在「设置 → 通用 → 错误上报」关闭；只发到 `reportUrl`（学校服务器），不用第三方服务。实现见 `lib/error-report.js`，只读本机已有的记录：

- 日志目录里的崩溃报告：文件名（时间与 host / web-boot / renderer / main），加上开头 2 KB 里的退出码、界面退出原因或 error 段第一行，只从中取错误码或指纹；新底座报告头为 `phase: startup` 的（Host 还没就绪）记为启动失败。Host 退出时再看 error 段末尾（stderr 的最后 16K 字符，Host 报告读开头 256 KB）里 V8/Node 致命输出的固定措辞：内存耗尽记 `oom/<码>`，V8 断言、`FATAL ERROR`、Node 断言记 `v8-fatal/<码>`；都没有而退出码是 crashpad 的 0xFFFF7001–7003（Host 以 Electron 的 Node 模式运行、没有崩溃处理程序时原生崩溃的终止码）记 `native/<码>`；
- 启动失败是哪些插件：Host 或界面的崩溃报告（读开头 64 KB）里是必需插件没起来的诊断时，另发 `startup-plugin` 事件，原因码为 `host/failed/<包名>`（Failed plugins 段）、`host/waiting/<条目 id>`（等服务而没起来的必需插件）、`host/incompatible/<包名>:<版本>`（因与这一版底座不兼容被停用）、`web-boot/failed|waiting/<包名>`。包名去掉开头的 `@`、版本去掉构建号；只有随包的包和 `@deepseek-ai`、`@ustc` 作用域的包报名字，用户自装的包和条目记 `user-plugin`，失败原因和堆栈不读；每类至多 3 个、每次至多 8 个，其余记 `<来源>/more`。服务端按原因码统计：`error_report.py --type startup-plugin`；
- DSH 新底座（0.2.201 起）：外壳经 `TOKENWORKS_DESKTOP_LOG_DIR` 传入 Electron 日志目录，桌面补丁在其中写两份只有固定字段的记录：`campus-diagnostics/`（启动开始、Host 就绪、工作区打开的用时与准备阶段用时，启动失败，GPU 进程退出，Linux 虚拟机、WSL 与无渲染设备时关掉硬件加速（`gpu-disabled`），界面无响应，界面内存超过 1.5/2/3 GB）和 `campus-updates/`（软件更新出错的环节与固定错误分类）；启动超过 60 秒时原因码带最慢的阶段（`app`、`prepare`、`host`、`window`），如 `60s/host`；版本取外壳设的 `TOKENWORKS_USER_AGENT_PRODUCT`；
- 模型平台超时：`lib/gateway-failures.js` 在学校路由的失败结果里认出超时，进程内直接计数，不经日志：流空闲超时记 `llm-timeout`，一直等不到响应记 `llm-request-timeout`，原因码为「路由/模型 ID」；
- EduWork 版（0.2.109 及以前）：更新器的 `update-trace.jsonl`（更新失败、回退、增量包回落）和 `desktop-host.log`（启动失败、启动超过 60 秒、启动中途被关掉，以及 GPU 进程退出、界面无响应、后台更新失败）。

每条只发事件类型、原因码、次数、时间和版本，整批附系统及版本、架构和随机安装 ID（`DSH_HOME/tokenworks-report.json`）。原因码只取阶段名、白名单里的系统错误码（如 `ECONNRESET`、`0xC0000005`）、Mac 更新报错的错误域与代码（如 `sparkle:2001`）和固定词（`timeout`、`access-denied` 等）；认不出的英文报错只发 6 位指纹（去掉路径、数字和中文后取哈希），纯中文报错记为 `other-zh`。日志原文、路径、用户名、对话都不会发出。登录后经 dsh-oidc 带令牌，服务端只换成 `sub_hash`；未登录也照样上报。

启动 1 分钟后第一次采集上报，之后每 30 分钟一次；同类事件合并计数，每批至多 20 条、每天至多 50 条，网络失败或服务端 5xx 留到下次。首次开启只补报一周内的崩溃和更新记录，日志从当前末尾读；关闭后丢掉未发的，重新开启从开启时起记。服务端字段校验、存储与保留期见 ai-bootstrap README「错误上报」。

## v1 读取的键

`inferenceProvider`（须为 `gateway`）、`inferenceCredentialKind`（须为 `static` 或缺省）、`inferenceGatewayBaseUrl`、`inferenceGatewayApiKey`、`inferenceGatewayAuthScheme`（v1 只接入 `bearer`）、`inferenceCustomHeaders`（v1 未接入）、`inferenceModels`、`expiresAt`、`configRecheckIntervalMinutes`、`disableNonessentialTelemetry`、`disableEssentialTelemetry`、`deploymentDisplayName`、`organizationInstructions`（读取，暂未注入提示词）、`banner`（取 `text`、https `linkUrl` 与十六进制 `backgroundColor`/`textColor`，显示为窗口底部通栏）、`imageModels`（生图模型，见下）。其余键只记录键名。

`imageModels` 只在个人 Key 授权了生图时下发。每项取 `name`、`endpoint`（须以 `/images/generations` 结尾）、`labelOverride` 与 `sizes`，坏条目只丢该条。插件把它们注册到核心 media-openai 的运行时服务 `mediaImageProviders`（`lib/image-providers.js`）：基地址为网关地址加端点去掉 `/images/generations` 的部分，请求带 `n: 1`、`response_format: "b64_json"`，没有 `sizes` 时不传 `size`。Key 不进注册信息，每次请求从当前配置取。每次拉取配置后按新结果注册或撤下；字段消失时生图工具随之不可用。生图模型不进对话模型列表，不影响默认模型。生成、审批、保存、超时与报错由核心处理。

## 验证

- 界面源码在 `src/client.ts`，由 `npm run build`（即 `node tools/build/build-client-bundles.mjs`，先 `npm ci --prefix tools/build/client-bundles --ignore-scripts`）打包成入库的 `lib/client.js`，产物要一起提交，流水线核对两者一致；登录页标志 `src/product-mark.png` 打包时以 data URL 内联。类型检查：`npm install && npm run typecheck`。
- `npm test`，覆盖系统证书整理（[`lib/system-ca.js`](lib/system-ca.js)：Windows 缓存了网站的中间证书、没有上级时，不让它挡住网站发来的证书链）、文档读取、模型服务配置、拉取循环的各状态、Key 热替换、日志不含 Key、校园网检测与 iWAN 提示，以及 `gatewayInfo` 与账户菜单扩展点。
- 已用 `ai-bootstrap` 以默认设置实际生成的文档核对读取结果，并用 `dsh-oidc` 自带的配置校验器（`resolveEnterpriseProfiles`）核对生成的模型服务配置。
- 0.2.0 起随正式版发布，登录、模型菜单与对话已在真实应用中验收；负责人已确认 0.2.3 功能验收正常；0.2.4 增加学校模型简介／额度下发和本机上限支持，剩余特定场景复测见 [待办](../../../docs/README.md)。

## 以后

bootstrap 核心可用于其他学校，但当前插件含校园网状态与 iWAN 提示等本校适配，通用化前需拆出学校配置与文案。支持 `inferenceCredentialKind: helper-script` 后，可与 Claude Desktop 共用 Holdfast 设备绑定凭证（策略模型 §11 E3）。

### 模型说明与本机上下文设置

`inferenceModels` 每项支持可选的 `description`（不超过 200 字符的短简介）和 `details`（不超过 4000 字符的详细说明），按纯文本展示。可选的 `badge` 是不超过 12 个字符的短标签（如「教职工专属」），显示在对话框模型选择中的名称后（「名称 · 标签」）和设置页模型卡片上；它只是提示，不限制谁能选用，访问控制由服务端按身份下发模型列表决定。`contextWindow` 与 `maxOutputTokens` 表示学校提供的上下文和输出上限；客户端不会根据模型名称猜测数值。字段缺失时保持兼容，可展示模型但不开放缺少预算信息的本机下调。

配套插件 [学校模型详情](../tokenworks-models/README.md) 在设置页显示完整信息，对话框显示同一数据的摘要；本机偏好与登录凭据分开存储，bootstrap 刷新不会覆盖偏好。`maxOutputTokens` 沿用现有映射进入适配器的 `maxTokens`，也用于输出预留预算；它不是独立的“小额默认输出”设置。
