# 产品组件清单

[English](README_EN.md)

词元工坊内置的只读 productComponents.list 服务，供「设置 → 关于」显示版本、来源及组件状态。构建入口根据 desktop.lock.json、官方 runtime.json、实际包版本和已选校园包生成 inventory.json；不读取 EduWork 装配目录或旧 release.json。

运行时读取公开构建信息并检查实际文件。视频复用 inspectMediaRuntime，Office 复用官方 discoverRuntime 并检查随包 Python 作者库；不会创建转换器、下载资源或执行工具。Electron 显示锁定版本及「已随包提供」，不冒充对独立桌面进程的探测。系统声音由系统提供；文件就绪不等于一次转换、浏览或合成已成功。

只读清单不读取凭据，返回值不含绝对路径、用户目录或日志。包标记 private，随 tools/Build-Desktop.ps1 构建。tools/Check-Campus.ps1 包含单元检查和真实官方 Gateway 探针；也可执行 node tools/probes/probe-component-inventory.mjs <校园目录> <官方源码目录>。本轮适配 Windows，旧 macOS 发行链路保留。

来源为学校核心 1d375d8834a91dca6d954d954cd0ba9850eaf5b5；保留 MulanPSL-2.0 与 MIT，详见 NOTICE、许可证和 tools/upstream/SOURCES.json。2026-11-04 独立模型复核及实际验证见 docs/audits/plugins/@chatecnu-work__dsh-component-inventory-native.md。最终完整安装包仍待验收。
