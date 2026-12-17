# 学校 OIDC 适配器

**简体中文** | [English](README_EN.md)

从学校维护的 EduWork 源码提取，在词元工坊仓库维护并随桌面安装包内置，不发布 npm 包。保留包名、协议、MIT 许可证及原有认证测试。学校入口从 Host 的已验签配置读取登录参数；网关 Key 仅驻留内存。

桌面无法打开浏览器时，可在系统对话框中复制登录链接，粘贴到浏览器继续登录。授权链接只经 Host 与桌面进程传递，不进入网页接口或日志。

在发行仓库运行 tools/Build-Desktop.ps1 构建，tools/Check-Campus.ps1 执行包检查。后者使用 .local/desktop-build.json 指向的官方检出和校园构建产物；构建依赖由 desktop.lock.json 锁定的官方 pnpm 锁提供，不在此目录单独 npm install。

检查涵盖类型、锁定依赖、编译后的客户端与 Host、认证测试、协议示例、文档链接、密钥扫描和许可证。依赖审计以锁定的官方提交加随仓学校补丁为准，拒绝额外的锁文件或根依赖清单改动；检查使用临时 Git 索引，不修改工作树及暂存区。真实学校登录在隔离桌面应用中验收。使用说明以词元工坊的构建与验收记录为准。第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
