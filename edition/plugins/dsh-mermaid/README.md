# Mermaid 图表

随词元工坊内置，在对话中将 Mermaid 代码块渲染为 SVG。点击放大，滚轮缩放，拖动平移；图表跟随界面明暗主题。脚本从安装包加载，不使用 CDN。

源自社区插件提交 2708cdf，本仓包名为 @ustc/dsh-mermaid，保留 [MIT 许可证](LICENSE)。Mermaid 版本及下载完整性在 [distribution.json](../../distribution.json) 的 vendorPackages 中锁定。

本地改动使用 dagre 默认布局，通过代码块 data-lang 识别 Mermaid。底座对应改动在 edition/desktop/deepseek.patch。修改后在开发应用检查正常图表、错误语法和主题显示。
