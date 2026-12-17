# DSH 本机使用概览

[English](README_EN.md)

词元工坊内置的只读统计页，显示活跃天数、连续天数、模型实际返回的 Token、工具与技能计数。无需单独配置；不上传统计或对话数据。包标记 private，随桌面构建，不发布 npm。

从官方 sessionQuery 的 Observation 读取事件，用完释放。通过 persistence.list({signal}) 比较 revision，未变化的冷会话复用摘要，活跃会话只折叠 cursor 后事件。继承事件按 inheritedEventCount 排除；运行耗时沿用官方 session-stats 算法，独立投影只计本会话模型和工具时间，排除继承及闲置时间。来源与许可见 NOTICE 和仓库 tools/upstream/SOURCES.json。

缓存保存在 profileContext.home 下 derived/activity-insights/v5/，仅含计数、日期、名称、耗时与 revision/cursor，不含正文、提示词、工具参数／结果、路径或工作区名称。读取校验文件大小及字段，旧缓存会重建。Token 缺失不估算，页面显示覆盖率和不可读会话数。

依赖 sessionQuery、profileContext 和 sessionProjections。可选 oidcAccounts 仅提供本地公开账号元数据，不读取网关 Key；账号变化立即清除旧头像。请求取消与卸载会停止扫描，多个调用者互不取消，最后一个离开时终止共享扫描。

默认 cacheMs=60000、concurrency=2、requestTimeoutMs=30000、profileTimeoutMs=3000、cacheNamespace=default。范围分别为 10 秒至 10 分钟、1–4、5 秒至 2 分钟、0.5–10 秒；命名空间只能为安全文件名片段，非法配置拒绝加载。

在发行仓库运行 tools/Build-Desktop.ps1 -DevelopmentOnly 构建，tools/Check-Campus.ps1 检查。插件测试：node --test edition/plugins/dsh-activity-insights/test/*.test.mjs。真实官方 Host 探针：node tools/probes/probe-activity-runtime.mjs <校园构建目录>。

2026-11-04：独立模型安全与界面复核见 docs/audits/plugins/@chatecnu-work__dsh-activity-insights-native.md。23 项行为检查及隔离官方 Host 探针通过；真实开发应用中文浅色、英文深色、刷新和 Token 切换已验看。最终完整安装包、真实退出账号后的刷新仍待验收。
