# 插件检查任务说明（给执行检查的模型）

这份文件是一个完整的任务说明，可以直接交给任意代码模型执行。规则来源是 [THIRD_PARTY_PLUGINS.md](../THIRD_PARTY_PLUGINS.md) 第 2、2.1、2.2 节；规则有变化时，以那份文件为准，并同步更新本文件。

## 你的任务

检查下面「检查范围」里的一个或几个插件，给出三类问题：安全、界面一致性、本校简化建议。**只读代码、只写报告**：不要改代码，不要提交，不要运行安装命令，不要访问网络。

## 环境

- 工作目录：`dsh-desk/`，下面有 `EduWork/`（核心）和 `TokenWorks/`（词元工坊发行版）两个仓库。
- 已组装的产品在 `~/tokenworks-build/macos-arm64/product/d/node_modules/<包名>/`，这里是实际随包发布的文件，以它为准；源码只作参考。
- DSH 共享控件库在同一目录的 `@deepseek-ai/dsh-client-ui-primitives/`（类型定义见 `lib/types/`）。
- 参照用的「标准」设置页：`@deepseek-ai/dsh-client-ui-settings-general/lib/client.js`、`@deepseek-ai/dsh-client-ui-settings-web-search/lib/client.js`。

## 检查范围

> 2026-10-28 按产品装配清单核对：随包非 DSH 插件共 **43** 个（内置启用 36、内部组件 6、默认停用 1）。逐包清单、版本与源码位置见 [_SCOPE.md](plugins/_SCOPE.md)，以那份清单为准；下表按来源分组，数字为旧稿计数。

| 类别 | 插件 | 源码位置 |
|---|---|---|
| 词元工坊自研 | `@ustc/tokenworks-bootstrap`、`-models`、`-usage`、`-skins`、`-guide`、`-mail-guard`、`-mail-defaults`、`@ustc/dsh-mermaid` | `TokenWorks/edition/plugins/` |
| EduWork 自研 | `@eduwork/dsh-wechat`、`dsh-request-concurrency`、`dsh-media-openai`、`workbench-native`，以及 `@chatecnu-work/*` 的 13 个 | `EduWork/dsh-plugins/`、`EduWork/packages/` |
| 上游 npm 发布 | `@eduwork/dsh-oidc`、`dsh-mail`、`dsh-artifact-services`、`dsh-knowledge-studio`、`dsh-memory`，`@shlv/dsh-literature` | 只看产品目录 |
| 第三方社区 | `@michengai/dsh-btw`、`@michengai/dsh-archive-manager`、`dsh-rewind-plugin`、`dsh-client-auto-continue` | `EduWork/third_party/<名称>/`（含 NOTICE.md） |

新引入或升级的插件，也按本说明检查。

## 一、安全

审读插件的 `lib/`（服务端和客户端），逐项回答：

1. 注册了哪些命令、工具、子代理、钩子；每个工具的参数有没有校验。
2. 网络：`fetch`、`http(s)`、WebSocket 访问哪些地址；地址是写死的还是来自用户、模型输入；有没有超时。
3. 文件系统和子进程：读写哪些路径，路径能不能被模型或用户输入控制（`../`、绝对路径）；有没有 `child_process`、`spawn`、`exec`。
4. 凭据：是否读取环境变量、凭据存储、ID Token；凭据有没有进入日志、会话内容、错误信息或发往第三方。
5. 动态代码：`eval`、`new Function`、远程下载代码、自动更新器、运行时 `npm install`、`dsh plugin add`。
6. 客户端：`innerHTML`、`dangerouslySetInnerHTML`、未转义的 Markdown 或 HTML，浏览器存储里存了什么，外链是否带 `rel="noopener noreferrer"`。
7. 数据边界：是否把会话内容写回主会话或发送到外部；没经过用户确认的写操作（发信、删除、发布）。

## 二、界面一致性

对照 [THIRD_PARTY_PLUGINS.md](../THIRD_PARTY_PLUGINS.md) 第 2.2 节「界面规范」，检查插件的每个界面（设置页、设置行、弹窗、侧栏、卡片）：

1. 控件：有没有自己画的按钮、开关、输入框、下拉，而不是用 `dsh-client-ui-primitives`。
2. 颜色：有没有写死的颜色（`#xxxxxx`、`rgb(`、`white`、`black`）或不带 `--dsw-alias-*` 的样式。只在一种主题下好看的配色，要具体指出。
3. 字号和间距：设置行是不是 `16px` 上下内边距、标题 `14px/20px`、说明 `12px/18px`；页面有没有多余的大标题。
4. 交互：勾选、展开、保存时其他控件会不会移位；保存方式是否符合「开关即存、输入类用一个保存按钮」。
5. 文案：有没有只有英文的地方、内部字段名、和其他页面叫法不一致的地方。

能运行 App 的话，在浅色和深色下各截一张图，附在报告里。

## 三、本校简化

词元工坊是中国科学技术大学的校内私有部署。对每个需要用户配置的插件，列出：

- 哪些配置项对本校是固定的，可以预先写好（服务器、地址、端口、默认模型等）；
- 哪些信息能从统一身份认证（OIDC：邮箱、姓名、学工号）自动获得；
- 简化后用户还剩哪些必须自己做的步骤。

参照例子：邮件助手已改成预填 `mail.ustc.edu.cn`、邮箱取自登录信息、只让用户粘贴客户端专用密码（`TokenWorks/edition/plugins/tokenworks-mail-defaults`）。

## 报告格式

每个插件写一个报告，保存为 `TokenWorks/docs/audits/plugins/<包名，/ 换成 __>.md`：

```markdown
# <包名> <版本>

检查日期：YYYY-MM-DD　检查者：<模型名>　依据：PLUGIN-REVIEW-BRIEF.md

## 安全
| 等级 | 位置（文件:行） | 问题 | 建议 |
（等级：高 / 中 / 低 / 说明；没有问题写「未发现」，并列出看过的文件）

## 界面一致性
| 位置 | 现状 | 规范要求 | 建议 |

## 本校简化
- 可预填：…
- 可从登录信息获得：…
- 用户剩余步骤：…

## 结论
一句话：可以内置 / 修改后内置 / 不建议内置。
```

要求：
- 每条问题都给出文件和行号，引用相关的那一行代码；拿不准的标「待确认」，不要猜。
- 不要把密码、Token、邮箱等真实数据写进报告。
- 只报告问题，不需要复述插件的功能介绍。
