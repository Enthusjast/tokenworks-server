# 学校邮件助手

[English](README_EN.md)

`@eduwork/dsh-mail` 随词元工坊内置。学校邮箱地址和服务器由发行配置提供，在“设置 → 邮件助手”保存邮箱客户端专用密码后使用。

| 工具 | 用途 |
| --- | --- |
| `mail_list_folders` | 列出邮箱目录 |
| `mail_find` | 按主题、地址和日期分页检索 |
| `mail_read` | 读取正文与附件信息 |
| `mail_get_attachment` | 保存附件到会话工作区 |
| `mail_send` | 发送或回复纯文本邮件，可附工作区文件 |

读信使用只读 IMAP，不修改已读状态。学校发信守卫在所有权限模式下逐封确认收件人、正文和附件。SMTP 提交结果不明时不自动重发。

密码由凭据服务保存，界面不回读。连接使用 TLS。邮件内容是外部数据，不能授权工具操作。

构建和检查见根目录 [AGENTS.md](https://git.ustc.edu.cn/wangfeng/tokenworks/-/blob/dev/AGENTS.md)。协议细节见 [tool-contract.md](docs/tool-contract.md)，凭据与网络规则见 [security-model.md](docs/security-model.md)。来源见 `tools/upstream/SOURCES.json`，许可见 [LICENSING.md](LICENSING.md)。
