**简体中文** | [English](AGENTS.en.md)

# 包内开发说明

遵循词元工坊根目录 AGENTS.md 和最新用户任务。此目录维护随包邮件助手源码，保留原包名、协议、测试与许可证；禁止 npm 发布。来源及原始哈希见 ../../../tools/upstream/SOURCES.json，官方桌面基线见 ../../../desktop.lock.json。

在当前开发根按 package.json 执行安装、构建和测试；以 manifest、lock 和实测判断 DSH 兼容范围，不随仓库移动调整版本。不要编辑生成文件。
