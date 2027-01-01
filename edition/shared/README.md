# edition/shared

tools、签名端（`tools/release/sign-content.mjs`）和插件共用的代码，不属于任何一个插件（代码质量审计 2026-12-15 R4）。

| 文件 | 用途 | 随哪些插件进安装包 |
| --- | --- | --- |
| `content-update-protocol.mjs` | 签名配置的清单格式、验签、地址限定 | tokenworks-desktop |
| `software-update-protocol.mjs` | 软件更新清单格式、验签、版本比较 | tokenworks-desktop；官方补丁按 `lib/software-update-protocol.mjs` 从已装插件加载它 |
| `authenticode.mjs` | Windows 安装包的 Authenticode 发布者校验 | tokenworks-desktop |
| `acp-tools.mjs` | 过滤邮件、记忆、微信发送和三个外部旁问工具 | tokenworks-qoder、tokenworks-antigravity、tokenworks-codex |
| `atomic-write.mjs` | 同目录写临时文件、fsync、改名，Windows 上改名被占用时退避重试。微信插件只复用同步改名重试 | tokenworks-bootstrap、tokenworks-desktop、tokenworks-remote、workbench-native、dsh-wechat |
| `product-agent.mjs` | 桌面壳给的产品记号（`TOKENWORKS_USER_AGENT_PRODUCT`）：User-Agent、完整版本、纯数字版本 | tokenworks-bootstrap、tokenworks-remote、tokenworks-failure-report |
| `acp-context.mjs` | ACP 模型窗口与发送前容量检查 | tokenworks-antigravity、tokenworks-codex |
| `campus.mjs` | 学校地址、域名、邮件主机、邮箱凭据引用、登录档案 id；与 `distribution.json` 由 `tools/test/shared-campus.test.mjs` 核对一致 | tokenworks-bootstrap、dsh-mail、tokenworks-remote（tokenworks-bootstrap、tokenworks-models 的界面打包时内联） |
| `typert-manifest.mjs` | 自研插件 `typert.host.js`、`typert.remote-client.js` 的按包名生成函数 | tokenworks-bootstrap、tokenworks-desktop、tokenworks-failure-report、tokenworks-models、tokenworks-remote、tokenworks-usage、workbench-native |

## 插件怎样用

- 插件在自己的 `lib/` 里放一个与共享文件**同名**的转一手文件，注释之外只有一行 `export * from '../../../shared/<名>'`，插件代码按 `./<名>` 引用它。源码树里的插件代码、测试和开发环境的软链都照常工作（Node 按真实路径解析）。
- 打包时 `tools/build/build-campus.mjs` 对每个原样复制 `lib/` 的插件调用 `tools/build/shared-files.mjs`：把转一手的文件换成共享文件本身，再检查 `lib/` 里的相对 import 都落在插件目录之内、指向存在的文件。所以安装包里每个插件自包含，路径和布局与搬家前相同；不用另外登记插件用到哪些共享文件。
- 共享文件 import 另一个共享文件（如 `software-update-protocol.mjs` 用 `./authenticode.mjs`）时，用它的插件要把两个都转一手，否则打包失败。
- 共享文件只能 import Node 内置模块和其他共享文件，不能依赖某个插件的 npm 包。
- 隔离构建的邮件和微信插件在 `src/` 下转发共享模块。`build-campus.mjs` 在计算缓存键和编译前把构建目录里的转发文件替换成共享源码。
- 转一手的文件在 `tools/upstream/SOURCES.json` 的 `addedFiles` 登记，插件归属另由 `firstPartyPlugins` 和上游来源分片维护。`tools/test/shared-files.test.mjs` 核对源码树里每个转一手文件的路径层数和同名。
- 客户端（浏览器端）代码经打包器构建，会把用到的共享代码直接打进 `client.js`，不需要转一手文件在安装包里。
- tools 直接从这里 import，不要 import 插件的内部文件。

## 改这里的代码

- 协议文件（`*-update-protocol.mjs`、`authenticode.mjs`）改的是签名格式和客户端行为，按协议改动对待：两端（签名端、已发布的客户端）都要兼容。
- 工具文件（`atomic-write.mjs` 等）改的是所有用到它的插件的行为。单测在 `tools/test/shared-*.test.mjs`，各插件原来的差异场景都在里面，改动后跑 `node tools/checks.mjs run repo`。
