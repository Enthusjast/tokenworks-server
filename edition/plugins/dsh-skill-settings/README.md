# 技能设置服务

[English](README_EN.md)

在 Host 中只注册一次 `chatecnu-skills`，持久保存技能启停设置。尚未打开工作区时也能访问这些偏好。

本模块只管理设置状态；技能发现与过滤由 Agent 作用域的技能 Provider 负责。

官方适配使用 Loader 的 volatile Config 与磁盘配置服务，不依赖旧 settings.register。disabled、enabled 和 defaultDisabled 保留原含义及旧名称映射。来源为学校核心 1d375d8 的 skill-settings-native，原检查及 MulanPSL-2.0／MIT 许可保留；逐文件摘要见 tools/upstream/SOURCES.json。
