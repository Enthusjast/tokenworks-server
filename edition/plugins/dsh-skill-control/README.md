# 技能可用性控制

[English](README_EN.md)

沿用官方 FileSystemSkillProvider 的解析、优先级、作用域、监听和资源路径，按 Host 的 chatecnu-skills 设置过滤模型与用户技能目录。个人目录取自 profileContext.home；内置技能使用随包目录，ASAR 安装时读取解包后的资源。

保留原机构凭据及登录绑定检查，图像技能随可用提供方出现；无关账户或迟到的旧提供方响应不会解除限制。旧技能名称映射到当前 artifact-* 名称。只读凭据状态，不获取或暴露 Key。

校园装配把完整学校、成果、Studio、浏览器和技能创建器资源放入统一技能目录，并关闭成果与 Studio 的直接注册；每个有文件系统技能的预设使用同一策略包装，Office 辅助技能遵循对应开关。CAD 默认关闭，用户明确开启后可供模型和手动调用。

源码及原测试来自学校核心 1d375d8 的 dsh-plugins/skill-control-native，逐文件来源摘要见 tools/upstream/SOURCES.json，MulanPSL-2.0／MIT 许可保留。当前 0.2.2-alpha.3 官方依赖下原策略／生命周期检查通过；完整校园 Host 探针为 tools/probes/probe-skill-policy-runtime.mjs。真实界面验收状态见 docs/CICD.md。
