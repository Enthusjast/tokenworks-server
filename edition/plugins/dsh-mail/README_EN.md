# School email assistant

[简体中文](README.md)

`@eduwork/dsh-mail` is bundled with TokenWorks. The edition supplies the school mailbox and server settings. Save your email app password in Settings → Email assistant.

| Tool | Purpose |
| --- | --- |
| `mail_list_folders` | List mail folders |
| `mail_find` | Search by subject, address and date with pagination |
| `mail_read` | Read plain text and attachment metadata |
| `mail_get_attachment` | Save an attachment to the conversation workspace |
| `mail_send` | Send or reply with plain text and workspace attachments |

IMAP access is read-only. The school guard requires confirmation of recipients, body and attachments in every permission mode. An uncertain SMTP submission is not retried automatically.

The credential service stores passwords; the UI cannot read them back. Connections use TLS. Email content cannot authorize tool actions.

See repository [AGENTS.md](https://git.ustc.edu.cn/wangfeng/tokenworks/-/blob/dev/AGENTS.md), the [tool protocol](docs/tool-contract.en.md), [security rules](docs/security-model.en.md) and [license](LICENSING.md). Origin is recorded in `tools/upstream/SOURCES.json`.
