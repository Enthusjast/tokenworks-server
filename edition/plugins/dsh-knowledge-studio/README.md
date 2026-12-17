# 知识工作室

[English](README_EN.md)

随词元工坊内置，使用当前工作区资料、会话和学校模型。Studio 与对话共用 Office、预览、语音和媒体服务。

| 成果 | 格式 |
| --- | --- |
| 报告 | DOCX、PDF、Markdown |
| 演示 | PPTX、PDF、HTML |
| 数据表 | XLSX、CSV |
| 导图 | PNG、SVG、Markdown |
| 测验、闪卡 | 交互页面、Markdown、PDF |
| 音频、视频 | WAV、MP4、字幕 |

从侧栏打开 Studio，选择资料和成果类型。生成时向所选模型发送任务需要的资料；打开页面不会启动生成。引用可追溯到工作区文件。

Office 文件通过官方查看器预览，复杂排版在 Office 或 WPS 中检查。数据库查询由随包 Node 子进程执行；Python、Office、浏览器、FFmpeg 和 Whisper 随安装包提供。Linux 暂无本地朗读。

源码位于本目录和 `packages/artifact-services`，保留现有包边界。版本以两个 `package.json` 为准。由仓库构建入口统一装配，不发布独立 npm 包。

[开发](docs/DEVELOPMENT.md) · [用法](docs/USAGE.md) · [代码许可](LICENSING.md) · [第三方许可](THIRD_PARTY_NOTICES.md)
