# Literature tools

[简体中文](README.md)

Bundled with TokenWorks. Search DBLP and arXiv, obtain BibTeX, download accessible full text and extract content. Describe your topic, date range or paper in chat.

Use official `job_output` and `job_kill` for background tasks. Extraction uses the current model. Search needs network access; full-text availability depends on the source.

`src/core` coordinates search; `src/dblp` and `src/arxiv` implement sources; `src/tool` connects tools and Jobs. Build and test through the TokenWorks repository.

See [NOTICE.md](NOTICE.md) and [LICENSE](LICENSE). Existing package and configuration identifiers are retained. This copy is not published separately.
