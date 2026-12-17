# 交叉验证修正笔记（02 报告 delta 发现适用性）

审计汇总时对 02 子代理「Windows delta 字段不匹配」发现做了交叉验证，结论需修正适用性。

## 02 子代理的原始发现（仅适用公版 GitHub 渠道）
- Go 更新器 `dsh-desktop/internal/updater/updater.go:49` 读 `json:"baseVersion"`。
- EduWork 发布脚本 `scripts/github-update-manifest.mjs:23` 写 `fromVersion` / `fromManifestSha256`。
- 结论原文：线上 delta 全部失效（静默回退全量 ZIP）。

## 交叉验证：词元工坊实际发布链路字段正确
词元工坊 **不走 GitHub 发布**（`tokenworks/docs/upstream/UPSTREAM-GAPS.md:53` 明确记录“词元工坊不走 GitHub 发布”），实际 Windows 发布链路是：

1. `ci/build-windows-delta.ps1`：`go run ./cmd/update-delta` 直接产出 Go 结构的 `baseVersion`，命名 `TokenWorks-<v>-from-<baseVersion>-windows-x64.delta.zip` 并写 `deltas-windows.json`。
2. `ci/release.sh:100-108`：用 `tools/delta-metadata.mjs` 的 `validateWindowsDeltas`（校验字段 `baseVersion`）核对.
3. `tools/update-source.mjs:100`：把 `delta.baseVersion` 写入线上清单。
4. 线上实证：`tokenworks-updates/static/stable/latest-windows-amd64.json`（0.2.105）实际 delta 字段为 `baseVersion`（5 条），与 Go `updater.go:49` 一致。

## 结论
- **对词元工坊**：delta 字段匹配，功能链路疑似正常（仍需真机确认 delta 能否实际生效，因为 `fromManifestSha256` 在 OSS 清单中未出现——OSS 链路不发射该字段，Go 侧也不校验它，属于“多余声明”，无功能影响）。
- **对公版/EduWork GitHub 渠道**：`github-update-manifest.mjs` 写 `fromVersion` 与 Go 读 `baseVersion` 不匹配，若该脚本被用于实际 GitHub 发布，delta 将全部失效。词元工坊不用此路径，故该中危降级为「公版渠道潜在风险」。
- 02 报告按 EduWork 仓库视角写成；本笔记用于向负责人准确传达。

## 附：推荐动作（在 02 修复建议基础上）
- 在 02 报告中标注该发现的“适用渠道”，避免负责人误以为词元工坊线上增量已失效。
- 若未来复用 `github-update-manifest.mjs`，须把字段改为 `baseVersion` 或加 Go 侧兼容。
