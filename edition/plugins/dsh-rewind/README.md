# 对话回退

[English](README_EN.md)

可只回退对话，也可连同受跟踪文件回退。快照位于当前应用数据目录，回退前先查看受影响内容。还原文件前，当前内容会先复制到该会话快照目录的 `pre-restore/` 下（保留最近 10 次），原路径记在其中的 `index.jsonl`。

随词元工坊内置，版本和来源见 [NOTICE.md](NOTICE.md) 与 `LOCK.json`。使用仓库构建入口，不单独安装或发布 npm 包。

学校适配是 `patches/` 里的构建期补丁文件（由 `tools/build/vendored-patches.mjs` 应用，见 `docs/THIRD_PARTY_PLUGINS.md`），检查通过 `tools/Check-Campus.ps1` 运行。原有许可证随包保留。
