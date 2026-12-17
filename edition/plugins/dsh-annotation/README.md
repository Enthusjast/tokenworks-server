# 历史批注显示

[English](README_EN.md)

`@eduwork/dsh-annotation` 在词元工坊里只做一件事：让旧会话中已经发送的批注继续按「批注 1、2…」的引用卡片显示。

新建批注的功能已移除。要引用回复里的一段话，请用官方的「引用文本」：选中文字后点「引用文本」，再在输入框里接着写。

## 为什么还保留这个插件

批注发送后，摘录和批注内容以带版本的结构化前缀写在那条用户消息里，没有另外的存储。去掉插件后，旧会话里的这些消息会直接显示协议文本。保留显示部分，旧会话看起来和原来一样。

## 保留和移除的内容

保留：

- 已发送批注的显示（`src/client/sent.js`，官方 `uiConversation.userText` 与 `conversation.user.text.node` 插槽）。
- 宿主侧 `agent/pre-step` 整理（`src/index.js`、`src/protocol.js`）：收到带批注片段的用户消息时，仍整理成同一格式。
- 协议与显示的测试。

移除：

- 选中文字后的「批注」按钮和批注编辑框。
- 输入框旁的「N 条批注」汇总、回复底部的批注编号。
- 提供给其他插件的选区操作扩展（`annotationSelection`）。

未知版本、未知字段、损坏格式和代码示例仍保留原文，不隐藏、不删除。

## 来源

本仓从学校核心 `1d375d8` 提取并维护，随词元工坊安装包内置，不发布独立 npm 包。原始文件哈希见 `tools/upstream/SOURCES.json`。

## 开发

```sh
npm ci --ignore-scripts
npm run check
```

上述命令在本插件目录运行；校园构建入口在隔离目录重建并运行同样的检查。

主许可证：木兰宽松许可证第 2 版；历史 MIT 代码与适用范围见 [LICENSING.md](LICENSING.md)。
