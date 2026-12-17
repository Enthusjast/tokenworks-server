#Requires -Version 7.0
# One-time cleanup of the four completed jobs inventoried on 2026-11-08.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$buildRoot = 'C:\tokenworks-builds'
$jobIds = @('31365', '31379', '31380', '31382')
$cache = 'C:\tokenworks-build-cache\review-20261108'
$archive = Join-Path $(if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } else { 'C:\tokenworks-releases' }) '0.2.108-test.20261105.459.31382\TokenWorks-Dev-0.2.108-test.20261105.459.31382-win-x64-signed.exe'
$archiveHash = '8107185b34b2a30f8b8ae37d1f4f2866fb9aaa1e4c116811434df6fde88b7309'
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $archiveHash) { throw 'Historical installer differs from its delivery record' }
$commit = (Get-Content "$PSScriptRoot/../desktop.lock.json" -Raw | ConvertFrom-Json).commit
$processes = @(Get-CimInstance Win32_Process)
$targets = foreach ($id in $jobIds) {
    $target = Get-Item -LiteralPath (Join-Path $buildRoot $id)
    if ($target.LinkType -or $target.Parent.FullName -ne $buildRoot) { throw 'Cleanup target is not a direct build directory' }
    $children = @(Get-ChildItem -LiteralPath $target.FullName -Force)
    if ($children.Count -ne 1 -or $children[0].Name -ne 'dsh' -or $children[0].LinkType) { throw "Unexpected files in $($target.FullName)" }
    $source = $children[0].FullName
    if ((& git -C $source rev-parse HEAD) -ne $commit) { throw "Unexpected checkout in $source" }
    if ($processes | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('/', '\').Contains($target.FullName, [StringComparison]::OrdinalIgnoreCase) }) { throw "Build directory is still in use: $($target.FullName)" }
    $target.FullName
}
if (Test-Path -LiteralPath $cache) { throw 'Review cache already exists; inspect it before rerunning cleanup' }
# Keep only pristine source and downloads; no old build outputs or signing tools.
& git clone --no-checkout --no-hardlinks "$buildRoot/31382/dsh" $cache
& git -C $cache checkout --detach $commit
New-Item -ItemType Directory -Path "$cache/apps/desktop/.desktop-build" -Force | Out-Null
Copy-Item -LiteralPath "$buildRoot/31382/dsh/apps/desktop/.desktop-build/downloads" -Destination "$cache/apps/desktop/.desktop-build/downloads" -Recurse
foreach ($target in $targets) {
    Write-Host "Removing completed build: $target"
    Remove-Item -LiteralPath $target -Recurse -Force
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $archiveHash) { throw 'Historical archive changed during cleanup' }
@{removed = $targets; sourceCache = $cache; historicalArchivePreserved = $true; freeBytes = (Get-PSDrive C).Free} | ConvertTo-Json
