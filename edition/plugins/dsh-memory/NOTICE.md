# dsh-memory notice

词元工坊 0.2.203 起随包附带 ECNU EduWork 的本地记忆插件 `@eduwork/dsh-memory`（0.2.205 起为 0.2.2），本地改动按文件登记在 tools/upstream/plugins/dsh-memory.json。许可证为木兰宽松许可证第 2 版，并保留历史 MIT 部分（`MulanPSL-2.0 AND MIT`，见 `LICENSING.md`）。0.2.109 随包的是同一插件的 0.1.2。

- 源码：<https://github.com/ECNU/EduWork/tree/main/packages/dsh-memory>，构建提交 `480eefef8571e78b17cb1925a943a6ad0001b323`
- 发布包：<https://www.npmjs.com/package/@eduwork/dsh-memory/v/0.2.2>，带 npm 来源证明（SLSA provenance，由 EduWork 的 `packages-release.yml` 在 `main` 上构建）
- 完整性：`LOCK.json`

## 功能

模型按需调用 `memory_remember`、`memory_recall`、`memory_forget` 记住和回忆事实，`memory_search_threads`、`memory_open_thread` 检索历史对话；「设置」里可查看、编辑、保留和删除记忆；命令 `/memories`。记忆只保存在本机，用于请求时随对话发给所选模型。

## 词元工坊里的组合（`edition/desktop/memory.patch.yml`、`edition/distribution.json`）

插件自带的 `cordis.patch.yml` 不使用：

- 原版把记忆存到单独的 SQLite 存储（`@deepseek-ai/dsh-storage-sqlite`），DeepSeek 官方桌面不带这个组件。词元工坊不改存储路由，记忆存在官方默认的 JSON 存储（数据目录 `storages/` 下）。插件只经 `storageDomain` 读写，与后端无关。
- 历史对话检索要用官方会话索引。官方默认不打开它（`openAt: never`）；这里与原版相同，放到数据目录的 `session-query-memory.sqlite3`，首次搜索时打开。
- 插件行 `memories` 写在随包插件清单（`edition/distribution.json` 的 `plugins`）里，由打包脚本插入，配置与原版相同（`enabled`、`search_prior_chats` 打开）。

从 0.2.109 升级时，旧数据目录 `memory.sqlite3` 里的记忆由 `workbench-native` 读出，经插件的 `importData` 导入（见 `edition/plugins/workbench-native/lib/memory-migration.js`），旧文件不改。

## 审核（2026-11-14，DSH 0.2.2-rc.2，同日底座升到 rc.3 后复核）

- 兼容：peer 范围 `>=0.2.1-rc.2 <0.3.0-0`，官方的兼容检查按含预发布版本比较，0.2.2-rc.2、rc.3 都在范围内；Cordis 4.1.0、schemastery 3.19.0 也在范围内。用到的官方组件（`dsh-storage-domain`、`dsh-session-query`、`dsh-tools`、`dsh-commands`、`dsh-llm`、`dsh-settings`、`dsh-typert-protocol` 及客户端几项）和 `zod` 都在官方桌面包里。
- 服务端（`lib/index.js`、`lib/core.js` 等，约 60 KB）：只引用上述官方组件、`zod` 和 `node:crypto`。没有文件系统、网络、子进程、环境变量访问，没有 `eval`。注册五个工具、`/memories` 命令和系统提示里的记忆段落；记忆写入有容量上限（默认 400 条）和淘汰规则，用户保留的不淘汰。
- 客户端（`lib/client.js`，约 350 KB，打包了 zod）：没有 `fetch`、WebSocket、`eval`、`innerHTML`、浏览器存储；出现的网址只有 zod 内置的 JSON Schema 标识。
- 数据边界：记忆和历史检索结果只进入当前会话的模型请求，不发往其他地方。

## 升到 0.2.2（2026-11-19，底座同时升到 DSH 0.2.2-rc.5）

- 与 0.2.1 相比，服务端文件（`lib/` 下除 `client.js` 外）完全相同；`package.json` 只改了版本、peer 范围（`|| >=0.2.2-rc.1 <0.2.3-0`）和开发依赖。
- `lib/client.js` 因打包进的 zod 从 4.4.3 升到 4.6.6 而重新生成（约 470 KB）。复查结果与 0.2.1 相同：只 `require("react")`，没有 `fetch`、WebSocket、`eval`、`new Function`、`innerHTML`、浏览器存储；网址仍只有 zod 内置的 JSON Schema 标识。
- npm 来源证明：EduWork `main` 上的 `packages-release.yml` 构建，提交 `480eefef85`，与发布包的 sha512 一致。

## 升到 0.2.3（2026-12-13，DSH 0.3.0-rc.1）

- 与 0.2.2 相比，服务端文件（`lib/` 下除 `client.js` 外）完全相同；`package.json` 只加了一个可选依赖 `@deepseek-ai/dsh-client-ui-primitives`（客户端注入列表里也加了它）、改了版本和开发依赖。peer 范围上游仍是 `<0.3.0-0`，本仓照旧把上界改为 `<0.4.0-0`。
- `lib/client.js`：记忆管理的弹窗、按钮、输入框、开关和标签改用官方基础组件（EduWork `5f6760cd`「复用 DSH 公共 UI 组件替换自绘弹窗与控件」）。复查结果与 0.2.2 相同：没有 `fetch`、WebSocket、`eval`、`new Function`、`innerHTML`、浏览器存储、`window.open`、`postMessage`；出现的网址数量不变（zod 内置的 JSON Schema 标识）；新增的外部模块只有官方基础组件。DSH 0.3 说明插件 `require('@deepseek-ai/dsh-client-ui-primitives')` 与 `/client` 拿到同一组导出，用到的 `Button`、`Input`、`Modal`、`Switch`、`Tag`、`IconCloseOutlineRegular`、`IconSearchOutlineRegular` 在 rc.1 都有。
- npm 来源证明：EduWork `main` 上的 `packages-release.yml` 构建，提交 `55753fc2bf`，与发布包的 sha512 一致。
- 发布于 2026-12-12；按 2026-12-13 起的规则（上游稳定版审计通过即升，不等两周）升级。

## 本地记忆工具的可见性

按全局和会话开关为模型提供工具和对应提示。关闭记忆或执行 `/memories off` 时隐藏五个工具，关闭历史检索时隐藏搜索和打开历史对话的工具。设置页仍可管理原有记录，存储路径和导入方式不变。

## 待在真机上确认

设置页（0.2.3 起用官方基础组件）的样式与本校界面规范是否一致（`docs/THIRD_PARTY_PLUGINS.md` 第 2.2 节）；记忆的写入、检索、删除；从 0.2.109 导入记忆。
