#Requires -Version 7.0
param([Parameter(Mandatory)][string]$Output, [switch]$Sign, [string]$BuildRoot = "$env:SystemDrive/tokenworks-builds")
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($Sign -or $env:CODESIGN -eq '1') { throw 'School certificates are production-only; test builds must be unsigned' }
if ($env:OFFICIAL_BUILD_RECORD -or $env:ARCHIVED_TEST_VERSION -or $env:UPLOAD_TEST -eq '1') { throw 'Test jobs build unsigned packages and retain them on the Runner only' }
$root = Split-Path $PSScriptRoot -Parent
$Output = [IO.Path]::GetFullPath($Output)
# 新底座的版本号在 desktop.lock.json，VERSION 属于旧底座的正式版。
$version = "$((Get-Content (Join-Path $root 'desktop.lock.json') -Raw | ConvertFrom-Json).productVersion)-test.$([DateTime]::UtcNow.ToString('yyyyMMdd')).$env:CI_PIPELINE_IID.$env:CI_JOB_ID"
Remove-Item Env:TOKENWORKS_CLIENT_ID, Env:TOKENWORKS_CAMPUS_BUILD_CACHE -ErrorAction SilentlyContinue
if ($env:CI_JOB_ID -notmatch '^\d+$') { throw 'CI_JOB_ID must be a numeric job id' }
# 开发 Runner 的磁盘只有 100 GB 级别：先清掉失败作业留下的构建目录、旧缓存和旧测试包归档，空间不够就在这里报错（ci/prune-runner-disk.ps1）。
& pwsh -NoProfile -File (Join-Path $PSScriptRoot 'prune-runner-disk.ps1') -BuildRoot $BuildRoot -Checkout $root
$buildRoot = [IO.Path]::GetFullPath($BuildRoot)
if (-not $env:TOKENWORKS_BUILD_ROOT) { $env:TOKENWORKS_BUILD_ROOT = $buildRoot }
$jobRoot = Join-Path $buildRoot $env:CI_JOB_ID
$upstream = Join-Path $jobRoot 'dsh'
if ($Output.Equals($jobRoot, [StringComparison]::OrdinalIgnoreCase) -or $Output.StartsWith($jobRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Package output must be outside the temporary build directory' }
if ($env:OFFICIAL_SOURCE_CHECKOUT) {
    # 本机调试用（CI 不设）：从已有的官方仓库检出锁定提交并带上已下载的运行时（tools/build/upstream-checkout.mjs）。
    # 这一步在 Build-Desktop.ps1 准备锁定 Node 之前，用的是 PATH 上的 node。
    $source = [IO.Path]::GetFullPath($env:OFFICIAL_SOURCE_CHECKOUT, $root)
    & node "$root/tools/build/upstream-checkout.mjs" --dest $upstream --from $source --copy-downloads | Out-Null
}
& pwsh -NoProfile -File "$root/tools/Build-Desktop.ps1" -UpstreamRoot $upstream -BuildVersion $version
$build = Get-Content "$root/.local/desktop-build.json" -Raw | ConvertFrom-Json
foreach ($sub in @("$Output/publish", "$Output/evidence")) {
    if (Test-Path -LiteralPath $sub) { Remove-Item -LiteralPath $sub -Recurse -Force }
}
New-Item -ItemType Directory -Force "$Output/publish", "$Output/evidence" | Out-Null
Copy-Item "$($build.upstream)/apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts/*-unsigned.exe" "$Output/publish"
Get-ChildItem "$Output/publish" -Filter '*.exe' | ForEach-Object {
    if ((Get-AuthenticodeSignature -LiteralPath $_.FullName).Status -ne 'NotSigned') { throw 'Test installer must be unsigned' }
    "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $($_.Name)" | Set-Content "$($_.FullName).sha256" -Encoding ascii
}
Set-Content "$Output/version.txt" $version
Copy-Item "$($build.source)/source-receipt.json", "$($build.source)/desktop.lock.json" "$Output/evidence"
# Preserve packages and source evidence before removing this job's working tree.
& pwsh -NoProfile -File (Join-Path $PSScriptRoot 'remove-build-tree.ps1') -Path $jobRoot -BuildRoot $buildRoot
