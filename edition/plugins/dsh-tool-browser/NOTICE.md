# 来源与维护

从学校核心提交 1d375d8834a91dca6d954d954cd0ba9850eaf5b5 的 dsh-plugins/tool-browser 提取 18 个文件，保留包名与工具协议。原始哈希记录在 tools/upstream/SOURCES.json。原模块未带独立许可文件，随附该提交根目录的 LICENSE、LICENSE-MIT 与 LICENSING.md，保留木兰与历史 MIT 义务；不发布 npm 包。

迁移改动：官方独占浏览器注册、有效配置读取、当前 profile 数据目录、执行中取消、DNS 私网询问，以及随包完整 Chromium 的共享路径。Playwright 改由锁定官方工具链的 1.63.0-alpha-2026-08-31 版本提供并随包复制，保留其许可。Chromium 保留自带许可与资源文件。

2026-11-04 由另一模型 gpt-6-astra 静态复核安全、界面一致性与学校配置简化，详见 docs/audits/plugins/@chatecnu-work__dsh-tool-browser.md。不增加设置页，使用官方工具卡片与权限界面。DNS 检查是导航前的权限判定，不能称为网络沙箱或重定向防火墙。真实交互探针使用合成站点；学校模型、可见浏览器与安装验证以构建与验收记录为准。
