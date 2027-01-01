# 来源与归属

本插件是词元工坊的一次适配尝试。基线客户端：

- `@deepseek-ai/dsh-client-ui-workspace` 0.3.0-rc.5，MIT，Copyright (c) 2026 DeepSeek；
  取词元工坊锁定版本（DSH 0.3.0-rc.5）已打 P14/P18/P20 等工作区补丁后的构建产物
  `vendor/ui-workspace.0.3.0-rc.5.client.js`，SHA-256
  `ee02586743882160ea13d0bc3f48d8bc9d30e45570956d8d33b74e2e7bacdef8`。
- 树形交互方案参考 BestQ-A/dsh-session-tree（MIT，commit `e77485cabdc4d16515cb6a32fb3e25e9bdd6e189`，
  https://github.com/BestQ-A/dsh-session-tree）。该插件原按 DSH 0.2.0-rc.2 构建；
  本适配没有使用它的预构建 client，只参考了“原生子代理父子关系、折叠计数、环路防护”
  的目标和部分显示思路。`src/hst-runtime.js` 按 0.3.0-rc.5 的 `SessionListState`
  和 `subagentCatalog` 重写。
- 本仓自己的改动：见 `scripts/adapt.mjs` 的字符串补丁及 `src/`。只改浏览器端的
  显示：不改会话记录、不改工作区归属、不发起网络请求、不改后端状态。

许可证：见 [LICENSE](LICENSE)（上游的 MIT 正文）。
