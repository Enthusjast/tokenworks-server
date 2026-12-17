#Requires -Version 5.1
# 校园检查链：在官方检出和校园构建上跑插件行为测试与运行时探针。检查项只在 tools/checks.mjs 的 campus 组里维护
# （`node tools/checks.mjs list campus`），这里只找到构建目录、把锁定的 Node 和 pnpm 放到 PATH 前面，再交给它。
# -Fast 只跑测试，跳过界面与运行时探针（它们要打包出的 Electron、浏览器和 Python）。
param([string]$UpstreamRoot, [string]$CampusRoot, [switch]$Fast)
$ErrorActionPreference = 'Stop'
$editionRoot = Split-Path $PSScriptRoot -Parent
if (-not $UpstreamRoot -or -not $CampusRoot) {
    $record = Get-Content -LiteralPath (Join-Path $editionRoot '.local/desktop-build.json') -Raw | ConvertFrom-Json
    if (-not $UpstreamRoot) { $UpstreamRoot = $record.upstream }
    if (-not $CampusRoot) { $CampusRoot = $record.campus }
    $env:PATH = "$(Split-Path $record.node -Parent)$([IO.Path]::PathSeparator)$(Split-Path $record.pnpm -Parent)$([IO.Path]::PathSeparator)$env:PATH"
}
$arguments = @('run', 'campus', '--upstream', [IO.Path]::GetFullPath($UpstreamRoot), '--campus', [IO.Path]::GetFullPath($CampusRoot))
if ($Fast) { $arguments += '--fast' }
& node (Join-Path $PSScriptRoot 'checks.mjs') @arguments
if ($LASTEXITCODE -ne 0) { throw 'Campus checks failed' }
