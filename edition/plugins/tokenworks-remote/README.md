# 手机远程（电脑端桥接插件）

[English](README_EN.md)

让登录同一学校账号的词元工坊手机端，经学校的中继、端到端加密地查看这台电脑上的会话、发任务、处理审批和提问。设计见 [docs/planning/MOBILE-BRIDGE.md](../../../docs/planning/MOBILE-BRIDGE.md)，协议在 tokenworks-mobile 仓库的 `docs/protocol/`。

- **手机 App 和微信最多开一个。** 设置导航里「远程控制」和「微信控制」挨着：「远程控制」是「允许 USTC 手机 App 远程控制」开关；「微信控制」由本插件注册，微信开着时里面就是微信自己的设置（原样嵌入，不改微信插件），停着时显示状态和切回的按钮，这一项不会消失。打开手机 App 时才连中继，同时经官方插件管理停用微信插件；启用微信或关掉开关时立即断开中继；会停掉另一边的操作先确认。老用户登录过微信的默认是微信，其余默认关闭（设计文档 §16）。学校还没给这个客户端开放远程时，这两页不显示，也不动微信，微信仍是它自己的设置页。
- **每台新手机都要在电脑前点一次「信任」**，对一下两边的 6 位核对码。没有自动接入，也不能由别的手机代为确认。可以在设备列表里逐台移除。
- **手机断线、锁屏、切到后台，都不会中止电脑上正在跑的回合。** 插件用进程内的 `sessionController.prompt` 发消息，回合归电脑所有；手机重连后按 `sinceSeq` 补上断线期间的内容。
- **审批和提问在电脑和所有已连接的手机上同时出现，先回答的生效。** 手机断开只是不再收到推送，插件不会替手机回答。
- **手机发起的任务必须走审批**：跳过审批（或 `auto` 预设）的会话不接受手机发来的消息，可以在设置页对单个工作区放开。终端、文件、插件、设置、权限这些只能在电脑前操作。
- 电脑的两把私钥用系统凭据存储（经「桌面服务」调 Electron `safeStorage`）包装后才写盘；系统凭据存储不可用时不能开启。
- 本地审计日志在数据目录 `tokenworks-remote/audit/`，只记哪台手机、什么时候、做了什么，不记任何内容，保留 180 天。

## 目录

| 路径 | 内容 |
| --- | --- |
| `lib/` | 宿主端，纯 JS，不依赖第三方包 |
| `lib/dsh/` | 对 DSH 的全部调用（`adapter.js`）、日志到条目的翻译、会话视图、审批和提问的竞答 |
| `src/client.ts` | 设置页，由 `tools/build/build-client-bundles.mjs` 打包成 `lib/client.js` |
| `vendor/` | tokenworks-mobile 的两份共享包：伴侣协议（编译好的 JS 和契约用例）、通道库（Wasm）。由 `scripts/sync-vendor.mjs` 从移动仓库**已推送**的提交生成，`VENDOR.json` 记来源和每个文件的哈希，不手改 |
| `test/` | 单元测试和端到端测试（本地中继 + 假 DSH） |

## 更新共享包

```bash
node edition/plugins/tokenworks-remote/scripts/sync-vendor.mjs --mobile <tokenworks-mobile 检出> --commit <已推送的提交>
```

需要 Rust 1.88.0（`wasm32-unknown-unknown`）和 wasm-bindgen 0.2.130。同步后跑测试：通道库的测试向量和伴侣协议的契约用例都在里面。

## 测试

```bash
npm --prefix edition/plugins/tokenworks-remote test
```

端到端测试需要 tokenworks-mobile 检出里编好的中继（`server/relay`），用环境变量 `TOKENWORKS_MOBILE` 指向检出；没有时跳过。
