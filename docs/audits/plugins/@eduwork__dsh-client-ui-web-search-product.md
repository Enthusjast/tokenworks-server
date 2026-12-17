# @eduwork/dsh-client-ui-web-search-product 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@eduwork/dsh-client-ui-web-search-product/`（行号相对该目录；`lib/client.js` 与源码目录同名文件内容一致，仅空白差异，行号可直接使用）。装配位置：`composition.json` 第 140–144 行（`eduwork-ui-web-search`）。来源与改动范围见包内 `UPSTREAM.md`：基于 `@deepseek-ai/dsh-client-ui-settings-web-search` 0.2.1-rc.2 重建，改了包标识、关闭 API 时恢复部署默认提供者、调整说明文案。

**本发行版的实际状态（重要）**：`composition.json:357-360` 停用了 `web-search-deepseek`（`"disabled": true`），而页面挂载条件是 `ctx.configForms.whileServed(['web-search-deepseek'], ...)`（`lib/client.js:510`）。因此**词元工坊当前不会显示这个设置页**，本报告的安全与界面结论对现状无实际暴露面，仅在将来重新启用 `web-search-deepseek` 时生效。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:11` | Host 半是空 `apply()`，不注册命名空间、不建端点、不起服务；只让插件出现在 Loader 里 | 无需修改 |
| 说明 | `lib/client.js:146` | 密钥不使用普通输入框：`SettingsSecretField` 只接收 `state.apiKey.text`（暂存）与 `apiKeyConfigured` 布尔，页面拿不到既有密钥明文 | 无需修改 |
| 说明 | `lib/client.js:348` | 只读探测：`ctx.remote.credentials.describe([ref])` 返回 `{configured, writable}`；并用「响应仍对应当前 ref」防串台（`:339-356`） | 无需修改 |
| 说明 | `lib/client.js:443` | 写入走 `ctx.remote.credentials.set(this.ref(), value)`，密钥进 Host 凭据域，不写设置文件，与页面文案 `:51`「不写入设置文件」一致 | 无需修改 |
| 说明 | `lib/client.js:463` | 凭据引用优先取设置里的 `apiKeyEnv`，否则回退常量 `DEEPSEEK_API_KEY`（`:230`）。词元工坊的学校网关 Key 走独立引用 `TOKENWORKS_BOOTSTRAP_KEY`（`@ustc/tokenworks-bootstrap/lib/provider-config.js:54`），本页不会覆盖学校 Key | 无需修改 |
| 低 | `lib/client.js:158` | `baseURL` 是自由文本，没有 http(s) 校验也没有主机白名单；只靠说明文案（`:55`、`:57`）提示「含 API 前缀的地址」。填了第三方地址后，Messages/Search 请求（含密钥）会发往该地址 | 提交前校验 `https:` 且提示「仅填写可信服务端」；或部署侧以只读锁定（见下） |
| 说明 | `lib/client.js:64` | 提供只读态文案「本部署的设置为只读。」，Host 可以把 `writable` 置 false，页面据此禁用控件（`:114`、`:150`） | 本校若要显示此页，应走只读 |
| 说明 | `lib/client.js:137` | 唯一外链是 DeepSeek 文档，`target="_blank" rel="noopener noreferrer"`（`:141`） | 无需修改；注：属于第三方文档站，校内可改指本地帮助 |
| 说明 | 全包 | 无 `innerHTML`/`dangerouslySetInnerHTML`、无浏览器存储、无 WebSocket；客户端只调 `remote.credentials.*` 与设置作用域 | 无需修改 |
| 说明 | `lib/client.js:507` | 订阅 `credentials/reference-updated` 后在 ref 匹配时重读状态（`:368`），不缓存密钥值 | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无。只有一个设置页插槽 `plugins.item`（`lib/client.js:510`）。
2. 网络：本包不发请求；端点由用户填写后交给 Host 的 provider 使用。页面里的固定 URL 只有 `api-docs.deepseek.com` 文档链接（`:19`、`:49`）。
3. 文件系统/子进程：无。
4. 凭据：只经 `remote.credentials.describe/set`；不回显、不进日志、不发第三方。
5. 动态代码：无 `eval`/`new Function`。
6. 客户端：primitives 组件 + `createSnapshotStore`，无直接 DOM 写入；外链带 `rel`。
7. 数据边界：只写设置命名空间与凭据域，不碰会话内容。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`NOTICE`、`UPSTREAM.md`、`lib/index.js`、`lib/client.js`；对照 `composition.json`（`web`、`web-search-deepseek`、`web-deepseek-api` 三处装配）与 `@deepseek-ai/dsh-base/cordis.patch.yml:470-486` 的上游默认值。

## 界面一致性

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/client.js:117` | 整页用 primitives 的 `SettingsForm` 承载，保存/丢弃/失败提示由表单统一（`formLabels`，`:77-85`），属「输入类用一个保存按钮」 | 控件用 `dsh-client-ui-primitives`；输入类一个主按钮保存 | 符合 |
| `lib/client.js:123` | 开关行是自写的 `<div>/<label>` 版式（`className: toggleRow`）包一个 primitives `Switch`，不是设置行组件 | 控件不自己画 | 低：版式可换成设置行结构；`Switch` 本身合规 |
| `lib/client.js:88` | 样式表只用 token：`var(--dsw-alias-label-primary)`、`label-tertiary`、`link`，无硬编码颜色 | 只用 `--dsw-alias-*`，深浅色都要可用 | 符合（本包是这 6 个里唯一完全无硬编码颜色的） |
| `lib/client.js:88` | 开关行字号 `13px`、说明 `12px`；行内 gap 16px | 标题 14/20、说明 12/18 | 低：`toggleRow` 改 14px/20px |
| `lib/client.js:510` | 无页面大标题，标题由插槽 `label: () => t('title')` 提供（`settings.section` 侧边栏） | 设置页不再画大标题 | 符合 |
| `lib/client.js:13`、`:43` | 中英双语文案齐备，术语统一（Messages API 基础地址 / Search·Fetch API 基础地址） | 中英双语，跟随界面语言 | 基本符合；`apiKey` 在中文里写作「API Key」（`:50`），与其它页可能叫「密钥」不一致（待确认其他页写法） |
| `lib/client.js:64` | 只读/不可用/保存失败三类状态都有独立文案（`:64`、`:65`、`:68`） | 状态 12px + `role="status"`，错误 `state-error-primary` + `role="alert"` | 待确认：由 `SettingsForm` 内部渲染，未逐行核对 role 与颜色 |
| `lib/client.js:139` | 外链指向第三方文档，`rel="noopener noreferrer"` | 外链 `rel="noopener noreferrer"` | 符合 |

未截图（未运行应用）。当前该页在词元工坊不渲染，无法也不需要截图。

## 本校简化

- 可预填：**无需用户配置，且页面当前不出现**。发行版把搜索/抓取固定为自研提供者：`composition.json:152-158` 的 `web` 配置为 `{"searchProvider": "eduwork-search", "fetchProvider": "http"}`（`eduwork-search` 即 `@chatecnu-work/dsh-tool-browser/search-auto`，`composition.json:145-149`）；`web-search-deepseek` 整行停用（`:357-360`），页面挂载条件不成立。
- 可从登录信息获得：与 OIDC 无关。模型的网关地址与 Key 由 `@ustc/tokenworks-bootstrap` 按登录后的 bootstrap 配置注册，不经过本页。
- 用户剩余步骤：无。若将来要重新开放「新版 Web 搜索 API」：需先在装配中恢复 `web-search-deepseek` 并提供 `baseURL` 预填（学校不提供 DeepSeek 直连，实际应保持关闭），否则不要显示此页；显示时应以只读方式避免用户改写端点。

## 结论

可以内置：Host 半为空、密钥只走凭据域且不回显、样式全部使用 `--dsw-alias-*` 变量，且在本发行版里根本不渲染；唯一遗留是端点自由文本缺少校验（`lib/client.js:158`），出现在页面前补上即可。
