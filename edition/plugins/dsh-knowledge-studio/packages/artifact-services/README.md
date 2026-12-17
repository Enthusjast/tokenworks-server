# 共享成果服务

[English](README_EN.md)

供词元工坊对话和 Studio 共用：Office 读写与预览、语音转写与合成、视频渲染。版本见 `package.json`，由发行仓库构建入口装配。

安装包提供 Python、LibreOffice Kit、Chromium、FFmpeg、Whisper 和模型。Windows 朗读使用系统音色，Linux 暂无本地朗读。运行时路径由桌面 Host 提供。

Word、Excel、PowerPoint 通过官方 Office 流程处理。预览读取实际文件，PDF 从保存后的 Office 文件转换；复杂排版在原生 Office 中核对。视频工程会执行工作区代码，渲染前确认来源。

接口与格式说明：[Office](docs/OFFICE_PROCESSING.md)、[预览](docs/OFFICE_PREVIEW.md)、[转写](docs/TRANSCRIPTION.md)。来源和许可见 [LICENSING.md](LICENSING.md)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

不单独发布 npm 包。测试通过词元工坊 `tools/Check-Campus.ps1` 运行。
