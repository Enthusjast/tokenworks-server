# 每夜构建版要不要构建：每台发布机自己判断，不接收别的 Runner 传来的变量。
#
# 以前由 Linux 开发机上的 check:nightly 判断，再用 dotenv 把 NIGHTLY_SKIP 传给三个 release:desktop:* 作业。
# Linux 开发机也跑未审的合并请求代码，dotenv 里可以被塞进任意变量（如 NODE_OPTIONS）带进签名机，
# 所以改成：上一次成功的提交记在各发布机自己的 tokenworks-releases/ 下（只有受保护的作业在这些机器上跑），
# 由 release 作业开头用本脚本比较，上传成功后再记下本次提交。各平台分开记：某个平台失败，只有它下一次重建。
#
# 只改 docs/、site/ 和根目录的 *.md 不算改动。读不到记录、记录无效、提交不在历史里时照常构建；
# 定时流水线设 NIGHTLY_FORCE=1 可强制构建。不是 nightly 定时流水线时什么都不做（Check 输出 build）。
#
# 用法：
#   pwsh -NoProfile -File ci/nightly-skip.ps1 -Platform windows -Check   # 标准输出最后一行是 skip 或 build
#   pwsh -NoProfile -File ci/nightly-skip.ps1 -Platform windows -Mark    # 上传成功后记下 HEAD
param(
    [Parameter(Mandatory)][ValidateSet('windows', 'macos-arm64', 'linux')][string]$Platform,
    [switch]$Check,
    [switch]$Mark
)
$ErrorActionPreference = 'Stop'
if ($Check -eq $Mark) { throw '只能指定 -Check 或 -Mark 中的一个' }

$nightly = $env:CI_PIPELINE_SOURCE -eq 'schedule' -and $env:BUILD_NIGHTLY_DESKTOP -eq '1' -and -not $env:CI_COMMIT_TAG
if (-not $nightly) {
    if ($Check) { Write-Output 'build' }
    return
}

$archiveRoot = if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } elseif ($IsWindows) { 'C:\tokenworks-releases' } else { Join-Path $HOME 'tokenworks-releases' }
$record = Join-Path $archiveRoot "nightly-last-built-$Platform"

$head = & git rev-parse HEAD 2>$null
if ($LASTEXITCODE -or $head -notmatch '^[0-9a-f]{40}$') { throw '读不到当前提交' }

if ($Mark) {
    New-Item -ItemType Directory -Path $archiveRoot -Force | Out-Null
    Set-Content -LiteralPath $record -Value $head -NoNewline
    Write-Host "nightly：$Platform 记下 $($head.Substring(0, 8))"
    return
}

function Test-Ignorable([string]$Path) {
    return $Path.StartsWith('docs/') -or $Path.StartsWith('site/') -or (-not $Path.Contains('/') -and $Path.EndsWith('.md'))
}

function Get-Decision {
    if ($env:NIGHTLY_FORCE -eq '1') { return @('build', 'NIGHTLY_FORCE=1，强制构建') }
    $last = if (Test-Path -LiteralPath $record) { (Get-Content -LiteralPath $record -Raw).Trim() } else { $null }
    if (-not $last -or $last -notmatch '^[0-9a-f]{40}$') { return @('build', "没有 $Platform 上一次成功的 nightly 记录，照常构建") }
    & git cat-file -e "$last^{commit}" 2>$null
    if ($LASTEXITCODE) { return @('build', "上一次的提交 $($last.Substring(0, 8)) 不在历史里，照常构建") }
    if ($head -eq $last) { return @('skip', "dev 仍是 $Platform 上一次 nightly 的提交 $($last.Substring(0, 8))，跳过构建") }
    $diff = & git diff --name-only $last $head 2>$null
    if ($LASTEXITCODE) { return @('build', "比较 $($last.Substring(0, 8)) 与当前提交失败，照常构建") }
    $changed = @($diff | Where-Object { $_ })
    $relevant = @($changed | Where-Object { -not (Test-Ignorable $_) })
    if (-not $relevant.Count) { return @('skip', "自 $($last.Substring(0, 8)) 起只改了文档或下载站（$($changed.Count) 个文件），跳过构建") }
    return @('build', "自 $($last.Substring(0, 8)) 起有 $($relevant.Count) 个文件改动（如 $(($relevant | Select-Object -First 3) -join '、')），构建")
}

$decision, $reason = Get-Decision
Write-Host "nightly：$reason"
Write-Output $decision
