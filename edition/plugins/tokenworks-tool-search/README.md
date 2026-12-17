# @ustc/tokenworks-tool-search

[English](README_EN.md)

词元工坊（TokenWorks）客户端可控 Tool Search 独立主机插件：仅在 Host 端运行，没有界面。通过按需检索并激活扩展工具，在保持提示词前缀缓存稳定的同时降低每轮请求的工具声明开销。

## 工作机制

- **安全默认开关**：配置项 `enabled` 默认为 `false`（关闭时完全旁路，支持一键关闭回滚）；`requireAdditionOnly` 默认为 `true`（仅当新会话首轮模型支持 `toolUpdate === 'addition-only'` 时启用延迟加载）。另支持 `extraAlwaysOn` 与 `extraDeferred` 自定义工具名或前缀。
- **工具分组策略**：
  - **常驻组（Always-On）**：基础核心工具、`search_tools`、`mail_*`、`memory_*`、`job_*`、`send_wechat`。在科研模式预设（`ustc-research` 及其兼容别名 `tw-research`）下，`literature_*` 亦视为预置常驻。
  - **延迟组（Deferred）**：`literature`（`literature_*`）、`knowledge_studio`（`knowledge_studio_*`）、`office`（`office_document`、`office_spreadsheet`、`office_presentation`、`office_pdf` 等 `office_*`）、`media`（图像、语音合成/转写、视频与媒体渲染工具）、`browser`（`browser`）以及外部 `mcp` 工具（前缀 `mcp__`，逻辑分类 `mcp:<server>`）。
- **静态系统提示词不变量**：向 `systemPrompt` 注册 `tokenworks-tool-search:catalog`（`order: 178`），引导段内容严格静态、字节恒定，绝不在系统提示词中枚举动态 MCP 列表或已激活工具，也不会随 `toolSet` 改变。
- **同步 O(1) 模型能力缓存**：监听 `llm/adapters-updated` 异步刷新 `${provider}/${model} -> toolUpdate` 缓存，`agent/created` 路径只做同步查表，绝不 `await` 错过 `tools.resolve()`。
- **统一会话状态机（0 `tool-removal`）**：
  - 处于 PTC（`run_code`）模式或被 Preset 屏蔽 `search_tools` 时直接旁路；
  - 恢复老会话、Completions 首轮会话及其 `/btw` 旁问时，若 `requestHeader().tools` 不含 `search_tools`，则同步隐藏 `search_tools` 并保持原工具集不变；
  - 恢复延迟会话或延迟父会话派生的 `/btw` / `fork` 时，自动保留 `requestHeader().tools` 中已激活的延迟工具；
  - 会话级粘性：新会话进入延迟模式后中途切换模型也不会撤回延迟状态；
  - 监听 `session/event`，在 `/rewind` 或上下文压缩导致 `surface.contentGeneration` 变化时，按存活表面事件同步重算已激活集合；
  - 监听 `tools/change`，在重入锁保护下及时隐藏新接入的 MCP 延迟工具。
- **两阶段精确可见性算法**：`search_tools` 先通过 `scopeParentOf(agent)` 只读检索父作用域可见工具（尊重 Preset 禁令，0 `tools/change`），再加重入锁原子安装新 `restrict` 后释放旧 `restrict`，并逐项复验 `ctx.tools.get(name, agent) !== undefined`，最终在 `output.presentationMeta` 写入 `{ activatedTools }`。

## 运行测试

```bash
npm --prefix edition/plugins/tokenworks-tool-search test
```
