# 文献工具

[English](README_EN.md)

随词元工坊内置，支持 DBLP、arXiv 检索、BibTeX、可访问全文下载和只读内容提取。直接在对话中说明主题、年份或论文信息。

后台任务通过官方 `job_output` 读取结果、`job_kill` 取消。全文提取使用当前模型。检索需要网络，部分全文受站点访问条件限制。

`src/core` 负责检索协调，`src/dblp` 和 `src/arxiv` 对接来源，`src/tool` 接入工具与 Jobs。配置字段见源码；构建和测试使用词元工坊仓库入口。

来源和许可见 [NOTICE.md](NOTICE.md) 与 [LICENSE](LICENSE)。原包名与配置标识保留，不另发 npm 包。
