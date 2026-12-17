# @chatecnu-work/dsh-component-inventory-native 0.1.0-dev

检查日期：2026-10-28　检查者：deepseek-flash（子代理）　依据：PLUGIN-REVIEW-BRIEF.md

审读范围：产品目录 `~/tokenworks-build/macos-arm64/product/d/node_modules/@chatecnu-work/dsh-component-inventory-native/`（行号相对该目录；该包无 `src/`，`lib/` 即作者源码，另有 `locale/`）。装配位置：`composition.json` 第 115–119 行（`eduwork-component-inventory-native`，`config: {}`）。纯 Host 服务：提供一个只读 Remote 方法给「关于」页。

## 安全

| 等级 | 位置（文件:行） | 问题 | 建议 |
|---|---|---|---|
| 说明 | `lib/index.js:156` | 只暴露一个 Remote 方法 `productComponents/list`，参数为空（`parameters: []`），无入参即无注入面；服务本身只读，注释明确「打开设置页不会下载或初始化环境」（`:83-85`） | 无需修改 |
| 说明 | `lib/index.js:13` | 所有文件读取都是固定的 `package.json`/清单文件，路径由环境变量与清单推导，不接受模型或用户输入；读取失败一律 `catch` 返回 null（`:13`、`:17`、`:21`） | 无需修改 |
| 说明 | `lib/product-inventory.js:20` | 路径拼接有目录逃逸防护：`resource()` 拒绝绝对路径，`relative()` 结果以 `..` 开头或为空即丢弃（`:22-23`）；清单里的 `path` 字段也一律用相对字符串（`product-inventory.js:64-68`） | 无需修改 |
| 说明 | `lib/index.js:31` | 对外返回的路径一律 `relativePath(programRoot, path)`（`:28-33`），出根或空值返回 `null`，不会把用户主目录绝对路径带到渲染层 | 无需修改 |
| 说明 | `lib/index.js:63` | 发行清单路径来自 `CHATECNU_WORK_RELEASE_MANIFEST`（`:63`、`:87`），数据根来自 `DSH_HOME`（`:98`），二者由桌面启动器设置，不来自模型；无清单时退化只报 DSH Core 与 Node（`:90-95`） | 无需修改 |
| 低 | `lib/index.js:40` | `resolvePackage()` 从 `import.meta.resolve()` 的目录逐级向上找 `package.json`（`:48-55`），一直走到文件系统根。模块名是硬编码的 `@deepseek-ai/dsh`，行为可预期；但若该包缺失，会做一次到根的目录遍历（成本极低，无风险） | 可接受；如要更严格可限制向上层数 |
| 说明 | `lib/product-inventory.js:61` | 读取 `remotion`/`@remotion/compositor-*/ffmpeg` 的 `package.json` 与文件是否存在来判断能力是否就绪（`:61-62`、`lib/index.js:120-127`），只读，不执行、不下载 | 无需修改 |
| 说明 | `lib/typert-schemas.js:16` | 返回值声明为 `.strict()` 的 zod 结构（`release` 字段逐项 typed、`status`/`source` 用枚举），超出字段会被拒绝。实际校验由 typert 协议执行（未逐一验证协议实现） | 无需修改 |
| 说明 | 跨包 | 该方法名出现在 `@eduwork/dsh-remote-access/lib/index.js:7071` 的白名单里，远程访问开启时外部可读这份清单；内容为版本号、组件状态、相对路径与锁哈希，不含凭据、会话或用户数据。`dsh-remote-access` 在本发行版默认停用（`composition.json:361-364`） | 若将来开放远程访问，复核这份清单是否需要过滤 `metadata`（含 `environmentLockSHA256`、`commit`） |
| 说明 | 全包 | 无 `child_process`、无网络、无 `eval`、无写文件；只有 `readFileSync`/`readdirSync`/`statSync`（`lib/index.js:3`、`product-inventory.js:1`） | 无需修改 |

补充说明（对应 brief 第 1 节 7 项）：

1. 命令/工具/子代理/钩子：无工具、无命令、无钩子；只注册 Cordis 服务 `productComponents` 与一个 Remote 方法（`lib/index.js:146-159`）。
2. 网络：无。
3. 文件系统/子进程：只读 `assembly.json`、`desktop-resources.json`、若干 `package.json`、`ffmpeg`/`python` 等可执行文件是否存在；路径全部来自清单与环境变量，有逃逸防护；无子进程。
4. 凭据：不读凭据存储、不读 ID Token、不读环境里的密钥；清单读取只取 `brand`、版本、`pluginConfig`（`product-inventory.js:60`，仅用于判断本地语音识别是否配置）。
5. 动态代码：无。
6. 客户端：本包无客户端代码（Remote 客户端描述符在 `lib/typert.remote-client.js`，只是 schema 声明）。
7. 数据边界：不写会话、不发外部；唯一的「外发」是清单里的 `feedbackUrl` 交给关于页拼 URL，且必须 `https://` 才采用（`product-inventory.js:33-34`）。

看过的文件：`package.json`、`README.md`、`README_EN.md`、`lib/index.js`、`lib/product-inventory.js`、`lib/typert.host.js`、`lib/typert.remote-client.js`、`lib/typert-schemas.js`、`locale/zh.json`、`locale/en.json`。

## 界面一致性

无独立界面：本包不渲染任何界面，只给「关于」页提供数据（界面在 `@chatecnu-work/dsh-client-ui-component-inventory`，另见该包报告）。

| 位置 | 现状 | 规范要求 | 建议 |
|---|---|---|---|
| `locale/zh.json`、`locale/en.json` | 提供 `meta.title`「组件清单服务」与 `meta.description`，中英双语 | 文案中英双语 | 符合 |
| `lib/index.js:80` | 组件 `id`（如 `office-suite`、`browser-automation`）与 `metadata` 的键（如 `environmentLockSHA256`、`chromiumRevision`）是内部字段名，原样交给关于页；是否翻译由前端决定 | 界面不出现内部字段名 | 前端问题，见 `@chatecnu-work/dsh-client-ui-component-inventory` 报告 |
| 全包 | 无颜色、字号、控件、外链 | — | 未发现 |

未截图（未运行应用）。

## 本校简化

- 可预填：完全无需用户配置——产品身份、组件版本、就绪状态全部从随包清单（`assembly.json`、`desktop-resources.json`）与运行时探测自动得到，`config: {}`。
- 可从登录信息获得：与 OIDC 无关（纯本机环境信息）。
- 用户剩余步骤：无。

## 结论

可以内置：只读、无网络、无子进程、路径有逃逸防护、返回值有严格 schema，暴露的只是版本与相对路径；无需任何配置。
