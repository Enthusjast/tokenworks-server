# @eduwork/dsh-media-openai 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-media-openai/`（实际随包发布文件，行号相对该目录；本包没有 `src/`，`lib/` 即源码）。装配位置：`product/composition.json` 第 47–53 行，`{"id": "eduwork-media-openai", "name": "@eduwork/dsh-media-openai", "config": {"providers": []}}`；发行配置 `product/resources/desktop/eduwork.jsonc:170-174` 与 `TokenWorks/edition/desktop/eduwork.jsonc:189-192` 同样是 `"media": { "providers": [] }`。**因此当前词元工坊包里本插件不注册任何图像/语音提供方，实际处于空配置状态**；下列安全结论是对“一旦配置 provider 之后”的代码审读。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:6`、`:24-64` | 不注册命令、工具、子代理；只向 `artifactServices` 注册语音/图像提供方（`:33`、`:48`），并转发 `credentials/*` 变更事件（`:66-67`）。模型侧调用必须经共享 Tool 的权限入口：非 `speech_synthesize`/`image_generate`/`image_edit` 名字的请求走 `dispatchShared` → `ctx.tools.execute(...)`（`:13-22`），参数用 `Object.fromEntries` 过滤 `undefined`；`result.isError` 直接抛错（`:18`） | 无需修改 |
| 说明 | `lib/config.js:36-37` | 服务地址只来自配置：`new URL(text(raw.baseURL))`，要求 `https:`（仅 `localhost`/`127.0.0.1`/`[::1]` 允许 `http:`），并拒绝用户名、口令、`search`、`hash`。地址不接受模型或会话输入 | 无需修改 |
| 说明 | `lib/core.js:181-188`、`:304` | 凭据只发往配置的 `baseURL`：`Authorization: Bearer <key>` 仅加在 `providerRequest`（`:185`）。当 provider 返回结果 URL 时，下载走**不带凭据**的 `fetchImpl(url.href, { signal, redirect: 'error' })`（`:304`），并要求 `https:`、无内嵌凭据（`:302`） | 无需修改 |
| 低 | `lib/core.js:297-310` | 结果 URL 下载只校验协议，不限制域名：provider 返回任意 `https://` 地址（如第三方 CDN 或内网 https 服务）都会被客户端直连拉取，最大 32 MiB。这是对服务端响应缺乏出站白名单的典型面（本地 SSRF 面很小，但会绕过学校网关的流量边界） | 限制结果 URL 与 `baseURL` 同源或加允许域名白名单；至少记录一次告警 |
| 说明 | `lib/actions.js:31` | 超时：`AbortSignal.any([parent, AbortSignal.timeout(180_000)])`，生成/编辑/语音共用；超时与父级取消都经同一 `signal` 传给网络请求（`fetch`，`lib/core.js:181`，`fetch` 中止会连带中断响应体读取）；本地缩放的子进程用父级 `exec.signal` 加自身 30 s 超时（`lib/image-output.js:15`）。读取响应体还受 32/64 MiB 上限（`lib/core.js:4-5`、`:148-176`） | 无需修改；如支持慢速大图可把超时做成配置项 |
| 说明 | `lib/core.js:189-195`、`:198-204`、`:217`、`:275` | 错误回显不含敏感值：网络失败统一成固定句子（`:191`），HTTP 失败只带状态码（`:194`），JSON/图片格式错误也不回显响应体或 URL；不打印 `Authorization`。全包无 `console.*`/logger | 无需修改（文案本地化见下节） |
| 说明 | `lib/actions.js:13-23`、`lib/config.js:39-42` | Key 来源只有两条：凭据库引用 `credentialRef`（默认 `EDUWORK_API_KEY`，`ctx.credentials.resolve`）或 `oidcProfileId`（`oidcAccounts.authorizedFetch`，先 `modelAuthorization(...)` 校验）。**不读环境变量取 Key**；显式拒绝把登录会话当作凭据（`credentialRef` 以 `DSH_OIDC_` 开头即报错，`:41`） | 无需修改 |
| 说明 | `lib/actions.js:41-43`、`:65-66` | Key 不进会话/工具结果：返回体只有模型名、文件路径、尺寸、MIME、字节数、音色等；`Authorization` 只在请求头里临时拼出（`lib/core.js:185`） | 无需修改 |
| 说明 | `lib/core.js:86-112`、`:127-146` | 生成文件写入工作区固定子目录 `.eduwork/generated/images` 或 `.../audio`（`lib/actions.js:37`、`:59`）：先 `realpath(resolve(projectPath))`，逐级 `mkdir(0o700)`，拒绝符号链接与非目录（`:105`），最后再 `realpath` + `isContained` 确认未逃出工作区（`:110`）；文件名 `<stem>-<时间戳>[-n].ext`，`open(path,'wx',0o600)` 独占创建（`:134`）。写文件前后各重新校验一次目录（`lib/image-output.js:24`、`:48`、`:55`，`lib/actions.js:63`） | 无需修改 |
| 说明 | `lib/core.js:317-340` | 图像编辑读取的是模型给的工作区相对路径：`realpath` 后必须仍在工作区内（`:320-321`），再比对 `dev/ino` 防替换（`:324-325`），单张 ≤50 MiB、合计 ≤100 MiB、最多 `editMaxImages`（1–16，`lib/core.js:343`）；只收 PNG/JPEG/WebP，遮罩必须是同尺寸 PNG（`:361`） | 无需修改 |
| 低 | `lib/image-output.js:9-19` | 子进程：`execFile(python, ['-I', runner, size, fit], …)`。python 路径取自环境变量 `DSH_OFFICE_PYTHON` 且必须是绝对路径（`:9-10`），参数已在上游被 `normalizeImageSize`/`choice` 限成 `WIDTHxHEIGHT` 与 `crop|pad`（`lib/core.js:56-61`），脚本路径由 `import.meta.url` 决定，无注入面。但 `env: environment`（`:15`）把**整个 `process.env`** 传给子进程，包含运行时可能持有的其它环境变量；`stderr` 被吞掉（`:16`）也增加排查难度 | 只传必要环境（`PATH`、`DSH_OFFICE_PYTHON` 等白名单）；失败时把 `stderr` 摘要放进内部错误信息（不进界面/会话） |
| 低 | `lib/config.js:77-84` | 发行默认值可从 `product/resources/desktop/media-defaults.json` 读入（`:80`），并按 `organizations` 过滤 `oidcProfileId`（`:83`）。词元工坊产品里**没有这个文件**（ENOENT 被吞），故无实际影响；一旦学校要预填服务地址，这个文件就是第三方地址的入口，需要随发行审计 | 引入该文件时把它纳入收件回执与审计清单，并固定为学校网关域名 |
| 待确认 | `lib/config.js:44-58`、`:59-72` | `apply()` 在插件加载时同步跑 `normalizeMediaConfig(raw)`（`lib/index.js:25`），配置写错（如 `images.nativeSizes` 为空、`defaultSize` 不在列表、`voices` 重复）会直接抛错。Cordis 里插件构造失败是否只影响本插件、不影响 Host 启动，未在本机验证 | 在开发包里用一份故意写错的 `media.providers` 验证启动行为与错误提示 |
| 说明 | `lib/index.js:28` | `available()` 用可选链 `ctx.get?.('oidcAccounts')?.modelAuthorization?.(...)`，服务缺失时表达式为 `undefined`，与 `=== true` 比较得 false，不会误判为可用；异常统一 `catch { return false }`（`:30`） | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无自有工具；只注册 artifactServices 的图像/语音提供方（`lib/index.js:33`、`:48`）并监听 `credentials/reference-updated`、`credentials/updated`。
2. 网络：`fetch` 只访问两类地址——配置的 `baseURL`（`/images/generations`、`/images/edits`、`/audio/speech`，`lib/core.js:280`、`:366`、`:406`）与 provider 响应里的结果 URL（`:304`）。无 WebSocket、无自动更新。
3. 文件系统/子进程：写工作区 `.eduwork/generated/`；`execFile` 只跑包内 `lib/resize-image.py`（`lib/image-output.js:6`、`:13`）；无 `npm install`、无远程代码。
4. 凭据：见上（凭据库/OIDC 两条路径，不读环境变量 Key，不进日志与结果）。
5. 动态代码：无 `eval`/`new Function`。
6. 客户端：本包没有客户端入口（`package.json` 无 `dsh.client`，无 `lib/client.js`）。
7. 数据边界：会话里生成的提示词/文本会随请求发往配置的服务地址（含学校网关或用户自填服务），这是功能本身的边界；生成结果只写本机工作区，不回写主会话上下文，除工具结果里的路径与尺寸。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/config.js`、`lib/actions.js`、`lib/core.js`、`lib/image-output.js`、`lib/resize-image.py`、`locale/zh.json`、`locale/en.json`；源码对照 `EduWork/dsh-plugins/media-openai/`（`diff -rq lib` 与产品完全一致，源码仓另有 `test/`）。

## 界面一致性

本包不含任何界面代码（无 `lib/client.js`、无 `dsh.client` 声明），不渲染设置页、设置行、弹窗或侧栏。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| 全包 | 无 JSX/CSS/颜色/字号/外链 | 控件用 primitives、颜色用 `--dsw-alias-*` | 未发现 |
| 跨包（不在本包） | **Key 输入不在本包**：`credentialRef`（默认 `EDUWORK_API_KEY`）由 DSH 模型设置的凭据行渲染，默认 `type="password"`，带一个「显示/隐藏」按钮（`node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js:159-183`；清空走 `:3176` 的 `ctx.remote.credentials.unset`）。默认掩码、可临时揭示、可清空 | 不外露明文、可清空 | 未发现（但该页不属于本包，界面细节应在模型设置页的报告里复查） |
| `locale/zh.json:2-5` | 只有 `meta.title`（“图像与语音服务”）与 `meta.description`，中英齐备 | 文案中英双语 | 未发现 |
| `lib/index.js:18`、`:35`（中文）；`lib/actions.js:27`、`:47`；`lib/core.js:191`、`:194`、`:202`、`:217`、`:275`、`:311`、`:392`、`:401`；`lib/image-output.js:10`、`:16`（英文） | 中英提示混排：中文如「媒体生成未获批准或生成失败」「请先登录对应企业或配置服务凭据」，英文如 `the configured media service could not be reached`、`local image resizing failed`。这些文本会进工具结果并可能被展示 | 用户可见文案中英双语、说法统一 | 统一为随界面语言的文案（本包无客户端，可由调用方按语言包装）；中文文案里的“企业”在本校语境应改为“学校/机构” |

未截图（未运行应用）。

## 本校简化

- 可预填：可以，而且这是最省事的一步——把 `media.providers[0]` 的 `baseURL` 写成学校网关地址（由 ai-bootstrap 下发的那一个），`protocol: "openai-compatible"`，`oidcProfileId` 指向统一身份登录产生的组织项，`images.model`/`speech.model`、`nativeSizes`、`voices` 用学校平台实际支持的清单。这样不需要 `credentialRef`，也不需要个人 Key（`lib/actions.js:14`、`:19-23`）。**当前发行版是 `providers: []`，即云端图像与语音全部关闭**，属于“先关掉”的保守状态。
- 可从登录信息获得：`oidcProfileId` 这一路完全依赖统一身份认证的登录态（`lib/index.js:28` 的 `modelAuthorization`），用户不需要知道地址与 Key；地址本身来自服务器下发的网关配置。
- 用户剩余步骤：目前没有（未启用）。若按上面启用，学生侧仍然零配置；前提是学校网关支持 OpenAI 兼容的 `/images/generations`、`/audio/speech`（图像编辑还要 `/images/edits`），这需要和服务端确认，否则用户只能自己填外部服务地址、自己出 Key。

## 结论

可以内置：无自有工具与界面，网络目标全部来自配置且强制 HTTPS、凭据只发往配置地址、结果下载不带凭据，有 180 s 超时与 32/64 MiB 上限，生成文件写入工作区受限目录，Key 不进日志与结果；当前发行版以 `providers: []` 关闭。若要在校内启用，建议用发行默认值预填学校网关 + `oidcProfileId`，并顺手修掉结果 URL 无域名白名单与子进程继承整个环境这两处。
