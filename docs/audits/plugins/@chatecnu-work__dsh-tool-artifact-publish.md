# @chatecnu-work/dsh-tool-artifact-publish 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-tool-artifact-publish/`（`lib/*.js` 未压缩，行号相对该目录）。装配位置：`composition.json:110-114`，`{"id": "eduwork-artifact-publish", "name": "@chatecnu-work/dsh-tool-artifact-publish", "config": {}}`。源码对照：`EduWork/dsh-plugins/tool-artifact-publish/`，产品与源码 `lib/` 相同。

入口说明：桌面产品的宿主会在 native profile 里把这一行的包名改写成 `@chatecnu-work/dsh-tool-artifact-publish/native`（`EduWork/dsh-host/native-profile.mjs:301`），所以**用户机器上生效的是 `lib/native.js`，不是默认的 `artifact_publish` 工具**；`lib/index.js` 只在旧内核/未改写的 profile 中生效。两条路径都审读了。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:14-43` | 默认入口只注册一个工具 `artifact_publish`，参数只有一个必填字符串 `relative_path`；`execute` 先归一化路径，再取 `exec.agent.session.header.cwd` 作为唯一根，`fs.resolve` + `fs.contains` 校验，要求普通非空文件；不复制、不生成、不修改、不删除 | 无需修改 |
| 说明 | `lib/core.js:12-19` | 路径校验：拒绝空值、`/` 开头、`//` 开头、Windows 盘符（`/^[a-z]:\//iu`）与 `..`；`path.posix.normalize` 后再判 `../`；允许带子目录 | 无需修改 |
| 说明 | `lib/core.js:3-10`、`:21-24` | 只接受视频/图片/音频/PDF/DOCX/XLSX/PPTX 扩展名，`.html`、`.svg`、`.env` 等不会进入成果卡片；MIME 由扩展名决定，不信任模型给的 MIME | 无需修改 |
| 说明 | `lib/index.js:20-42` | 输出 schema 只有 `relativePath/mime/bytes`；`presentCall` 只登记卡片位置，`presentResult` 只给标题，不写文件、不发网络 | 无需修改 |
| 说明 | `lib/native.js:7-60` | 桌面实际入口不注册工具，只挂 `tools/post-execute` 与 `tools/result`：成功结果里的 `relativePath` 仍要在会话 cwd 下 `lstat` 为普通文件、`resolve` 后 `contains` 才登记；失败/取消/超时/越界不登记；嵌套调用最多 64 个，外层失败会丢弃子调用；最终只 `session.append('deliverables/presented', { files:[{path}] })` | 无需修改 |
| 说明 | 全包 | 无 `fetch`/WebSocket/外网地址，无 `child_process`、`eval`/`new Function`，不读环境变量与凭据；无 `writeFile`/`rm`/`copyFile`（全包检索只有 `fs` 读与 stat） | 无需修改 |
| 低 | `lib/index.js:30-38`；`lib/native.js:20-40` | 发布不要求文件由本次/本轮生成：任何已在会话工作区、扩展名在允许表内的非空文件都能被登记成成果卡片。它只读展示、不复制不上传，但模型可以把用户工作区里既有的文件（例如含敏感信息的 PDF）主动推到对话里 | 在工具描述/native 适配器里限定“本轮刚生成或本会话刚写入”，或至少在卡片上标注来源；把“只登记已有文件”写进 README 的安全说明 |
| 低 | `lib/core.js:27-39`；`lib/index.js:41` | `presentCall.title` 用的是**未归一化**的原始 `relative_path`，非法值（`../x`、绝对路径）也会拼进标题；React 按文本渲染，无 HTML 注入，但会把非法原值展示给用户。另外只读工具的 `kind` 写成 `'edit'`，与语义不符 | 标题改用归一化后的路径，`kind` 改为 `'read'`；非法路径时标题只写固定文案 |
| 说明 | `lib/native.js:42-61` | 数据边界：native 入口唯一的写入是会话日志的 `deliverables/presented`（相对路径列表），不进入模型消息、不发第三方；`artifact_publish` 旧入口没有写操作 | 无需修改 |
| 说明 | `locale/zh.json`、`locale/en.json` | 只有插件清单标题/说明，无用户数据 | 无需修改 |

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/core.js`、`lib/native.js`、`locale/zh.json`、`locale/en.json`；跨包核对 `EduWork/dsh-host/native-profile.mjs`（入口改写）、`@deepseek-ai/dsh-tools`（`defineTool` 参数/输出校验）。

## 界面一致性

本包没有独立设置页或弹窗；“发布”结果作为 DSH 成果卡片出现，卡片本体由官方成果区和 `@chatecnu-work/dsh-client-ui-media-artifacts` 渲染（见对应报告）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `lib/index.js:41`、`lib/core.js:37` | 卡片标题是英文 `Artifact ready` / `Publish artifact · <path>`，会直接显示给中文用户 | 用户可见文案中英双语、跟随界面语言 | 改为中文（“产物已就绪”“已发布 …”）或走 `locale` 字典；路径作为副标题 |
| `lib/core.js:37` | `kind: 'edit'` 会让只读发布看起来像一次编辑 | 卡片语义与行为一致 | 改为 `read`/通用文件语义 |
| 全包 | 无自绘按钮、颜色、字号；无外链 | 只用 `--dsw-alias-*` 与 primitives | 未发现 |

未截图（未运行应用）。

## 本校简化

- 可预填：无配置项（`config: {}`）。宿主已经把桌面入口改写为 `/native`，学校的发行配置不需要再做任何事。
- 可从登录信息获得：无。发布只依赖当前会话工作区，不需要账号、服务器或密钥。
- 用户剩余步骤：无。模型调用后卡片出现在会话里，用户点预览/打开即可；若限定“只发布本轮产物”，用户也不需要额外确认（只读展示，无外部副作用）。真正需要确认的写操作（覆盖、删除、上传）本插件都没有。

## 结论

可以内置：只读、路径受会话工作区约束、无网络/凭据/子进程，桌面入口只追加会话成果事件；建议把卡片标题中文化、`kind` 改为只读语义，并在描述里限定“发布本轮生成的文件”。
