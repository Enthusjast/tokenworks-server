# 个人技能管理

[English](README_EN.md)

随词元工坊内置，提供个人技能创建、目录导入和可恢复移除。技能写入当前官方配置的 `home/skills`，移除后保留在 `home/.skill-trash`；不操作其他安装的数据目录。

来源为学校核心 `1d375d8834a91dca6d954d954cd0ba9850eaf5b5` 的 `dsh-plugins/skill-manager-native`，原测试和 MulanPSL-2.0／MIT 许可保留，逐文件哈希见 `tools/upstream/SOURCES.json`。官方适配使用 `profileContext.home` 和锁定的完整 YAML 解析器；保留名称、路径、链接、文件数量及大小校验，不再吞掉安装暂存目录的清理失败。

侧栏「技能」是唯一的管理页（设置里不再重复放一页），支持搜索、创建、导入含 `SKILL.md` 的文件夹和即时启停；个人技能的移除须确认，之后可从 `.skill-trash` 恢复。管理页展示关闭和未就绪的技能，并汇总当前会话发现的项目技能；已保存停用设置但未发现的技能仍可重新启用。切换会话或预设后刷新，不在此移除项目或内置技能。中英文界面使用官方控件与主题。

在发行仓库运行 `node --test edition/plugins/dsh-skill-manager/test/*.test.mjs`；构建后运行 `node tools/probes/probe-skill-manager-runtime.mjs <校园包目录>` 和 `node tools/probes/probe-skill-policy-runtime.mjs <校园包目录> <官方源码目录>`。24 项检查通过，官方 Loader/Gateway 验证文件安全、权限、服务要求和开关策略。真实应用已验证创建、目录导入、引用字节、开关与菜单刷新、学校模型调用及中英文浅深色页面；最终 UI 移除与完整安装包验收仍待完成。状态见 `docs/CICD.md`，独立复核见 `docs/audits/plugins/@chatecnu-work__dsh-skill-manager-native.md`。

新增侧栏／项目汇总已通过构建和 12 项相关模型／展示检查，真实窗口验收等待负责人离开电脑的信号；不计入上述历史 UI 验收。
