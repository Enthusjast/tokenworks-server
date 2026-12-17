# @chatecnu-work/dsh-artifact-preview-native 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-artifact-preview-native/`（`lib/*.js` 未压缩，行号相对该目录）。装配位置：`composition.json:95-99`，`{"id": "eduwork-artifact-preview", "name": "@chatecnu-work/dsh-artifact-preview-native", "config": {}}`。源码对照：`EduWork/dsh-plugins/artifact-preview-native/`；产品与源码仅 `lib/reveal.js` 不同（产品改用官方 `revealNativePath`，源码是旧的 `child_process` 实现，产品为准）。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:157-172` | 只注册 4 个 Typert remote 方法：`read`、`reveal`、`importFiles`、`importNativeFiles`。不注册模型工具、命令、子代理，也不挂工具钩子；模型无法直接调用 | 无需修改 |
| 说明 | `lib/typert-schemas.js:3-4`、`lib/index.js:82-84` | 入参是 `z.string()` 的 `sessionId` 与 `relativePath`，业务层再判空、从官方会话 header 取 cwd；`session-workspace.js:1-19` 先读 live 会话 header，再回退只读 Session Query 的 `observeSession`，不接受调用方给 cwd | 无需修改 |
| 说明 | `lib/index.js:82-91` | 路径边界完整：`fs.resolve('.')` 取会话工作区根，`fs.resolve(relativePath)` 后 `fs.contains(root, target)`，拒绝 `../`、绝对路径和符号链接逃逸；目标必须是普通文件 | 无需修改 |
| 说明 | `lib/index.js:46-57`、`:60-79` | 预览流不暴露文件路径：签发 24 字节随机 token（base64url），最多 32 个、30 分钟过期，重开时按 ticket 重新 `fs.resolve` 并再查 `contains`；`streamToken` 只接受 32 位 URL-safe 字符（`lib/stream.js:29-37`） | 无需修改 |
| 说明 | `lib/stream.js:9-16` | 响应头齐备：`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'`、`Referrer-Policy: no-referrer`；下载文件名走 RFC 5987（`:23-27`），Range 解析有边界（`lib/core.js:37-55`） | 无需修改 |
| 说明 | `lib/index.js:93-124`、`lib/core.js:3-23` | 格式白名单决定 MIME：图片/音频/视频/PDF 走流，DOCX/XLSX/PPTX 走 Office 渲染，其余文本按 UTF-8；未登记扩展名直接拒绝。文本读上限 2 MiB、二进制 16 MiB，Office 源文件另有 64 MiB 上限 | 无需修改 |
| 说明 | `lib/index.js:99-103`；跨包 `@eduwork/dsh-artifact-services/lib/office-preview.js:41-96` | Office 预览委托共享服务：`execFile(python, args)` 无 shell、45 秒超时、stdout 上限 24 MB、源 ≤64 MB、每次在 `mkdtemp` 隔离目录里写快照并在 `finally` 删除；本包不直接起子进程 | 无需修改；升级 `dsh-artifact-services` 时复核这些上限 |
| 低 | `lib/index.js:141-155`；`lib/workspace-import.js:122-134` | 桌面拖入依赖环境变量 `CHATECNU_WORK_FILE_INTAKE_ROOT`：本包只校验它是绝对路径、非符号链接目录，grant 目录名必须 32 位 hex 且 realpath 在根内。仓内没有找到该变量的设置方（**待确认**桌面壳），未设置时桌面拖入会报「桌面文件暂存区不可用」，浏览器回退路径另有 4 MiB 限制；桌面路径是否回退取决于壳 | 在 README/桌面壳文档写明由谁创建该目录、权限 0700，并在缺失时给出可操作提示 |
| 低 | `lib/index.js:131-140`；`lib/workspace-import.js:5-7,105-120` | `importFiles` 的服务端上限是单文件 64 MiB、20 个、合计 128 MiB，但单次 RPC 的 JSON/base64 字符串本身没有独立上限（64 MiB 文件约 85 MiB 文本）。渲染层一旦被攻破，可一次传入接近 170 MiB 的 base64 造成内存峰值 | 对请求体总字节设上限，或改成流式/一次性 grant（桌面路径已如此） |
| 低 | `lib/session-controller.js:1-26` | 该模块没有被 `lib/index.js` 或任何 composition/依赖引用（全包检索无 import），README 声称的「Windows Explorer 选中文件」扩展实际未安装；一旦接线，它改写 `sessionController.revealPath` 私有字段（`:11-18`），属脆弱接口。`lib/reveal-upstream.js` 与 `lib/reveal.js` 内容重复且同样无人引用 | 要么把它接入桌面 composition 并加回归测试，要么删除死文件并修正 README |
| 说明 | `lib/index.js:125-129`；`lib/reveal.js:1-7` | 文件定位使用官方 `revealNativePath`，路径先经 `resolveTarget` 的工作区校验；没有自拼命令行 | 无需修改 |
| 说明 | `lib/workspace-import.js:14-34,105-120` | 导入落地有防护：文件名做 NFC、去控制字符、Windows 保留名加前缀、截断到 140 字符；写 `.chatecnu/attachments/` 用 `flag:'wx'`（不覆盖）与 `0600`，失败回滚已创建文件；只写会话工作区 | 无需修改 |
| 说明 | 全包 | 无 `fetch`/WebSocket/外网地址，无 `eval`/`new Function`，无凭据/环境变量读取（仅上述 intake root）；不写回会话、不发第三方 | 无需修改 |
| 说明 | `lib/index.js:157-172` | 数据边界：remote 方法对所有已连接渲染层可见，按 `sessionId` 定位而不校验调用方身份；本机单用户场景可接受，若启用 `@eduwork/dsh-remote-access` 需另行评估（该插件默认停用） | 在远程访问场景下加按连接/会话的授权或直接禁用这些方法 |

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/core.js`、`lib/stream.js`、`lib/office.js`、`lib/reveal.js`、`lib/reveal-upstream.js`、`lib/session-controller.js`、`lib/session-workspace.js`、`lib/workspace-import.js`、`lib/typert-schemas.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`locale/zh.json`、`locale/en.json`；跨包核对 `@eduwork/dsh-artifact-services/lib/office-preview.js`。

## 界面一致性

本包不渲染界面：没有 `./client` 导出、没有 `dsh.client` 声明，`locale/*.json` 只有插件的 `meta`。预览 UI 在 `@chatecnu-work/dsh-client-ui-media-artifacts`（会话内预览/媒体卡片）和官方 `dsh-client-ui-sidebar-documentpreview`（侧栏文档预览）里，见对应报告。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `locale/zh.json`、`locale/en.json` | 只有插件清单的标题/说明 | 用户可见文案跟随界面语言 | 无需修改 |
| 全包 | 无颜色、字号、按钮、外链 | 只用 primitives 与 `--dsw-alias-*` | 未发现 |

未截图（未运行应用）。

## 本校简化

- 可预填：无配置项（`composition.json:95-99` 为 `config: {}`）。Office 预览的字体指纹取 `DSH_OFFICE_FONT_FINGERPRINT` 等环境变量，由随包运行时决定，用户无需填写。
- 可从登录信息获得：无。预览只依赖当前会话的工作区，不需要账号、服务器或密钥。
- 用户剩余步骤：无配置。用户只需在会话里点「预览/定位/打开」；桌面拖入文件依赖外壳提供 intake 目录（见安全表）。

## 结论

可以内置：路径被限制在会话工作区且每次重开流都重校验，预览只走随机 ticket，响应带 sandbox CSP，Office 渲染经无 shell 的子进程且有尺寸/超时上限；建议补导入请求体上限，并把未接线的 `session-controller.js` 接上或删掉。
