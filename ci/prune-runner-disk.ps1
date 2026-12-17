#Requires -Version 7.0
# Keeps a Windows development Runner's disk from filling up (test builds only; the signing machine keeps its release archives).
# Runs at the start of every Windows test build (ci/build-official-test.ps1) and only touches these places:
#   - <build root>\<job id>: build trees a failed job left behind (a finished job removes its own), older than a day and not
#     in use by any process; the current job's tree is never touched;
#   - <build root>\.cache\runtime and \.cache\npm: files not written for 30 days (they are downloaded again when needed);
#     the official source mirror in \.cache\upstream is kept;
#   - <build root>\.cache\official-tree: the merge-request checks' compiled official source (tools/Build-Desktop.ps1
#     -OfficialBuildCache), about 3 GB; removed only when the disk is short of room and no job holds its lock;
#   - <archive root>\<version>-test.*: test installers archived for re-upload; the newest 5 are kept (all are in the
#     project's Package Registry); release archives (versions without -test) are never touched;
#   - <checkout>\.local\ci-<job id>: per-job evidence folders older than 14 days;
#   - <checkout>\.local\campus-*, \.local\src-*, and \.local\update-electron-*: leftover build/probe trees (one checkout runs one job at a time).
# Then it fails the job early when less than 25 GB stays free, listing what takes the space, instead of failing mid-build.
param(
    [Parameter(Mandatory)][string]$BuildRoot,
    [Parameter(Mandatory)][string]$Checkout,
    [string]$ArchiveRoot = $(if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } else { 'C:\tokenworks-releases' }),
    [int]$KeepArchives = 5,
    [int]$MinFreeGB = 25,
    [switch]$WhatIf
)
$ErrorActionPreference = 'Stop'
$buildRoot = [IO.Path]::GetFullPath($BuildRoot).TrimEnd('\', '/')
$checkout = [IO.Path]::GetFullPath($Checkout).TrimEnd('\', '/')
$archiveRoot = [IO.Path]::GetFullPath($ArchiveRoot).TrimEnd('\', '/')
$now = [DateTime]::UtcNow
$currentJob = "$env:CI_JOB_ID"

function Remove-Entry([string]$Path, [string]$Why) {
    Write-Host "prune: $Why -> $Path"
    if ($WhatIf) { return }
    if ((Get-Item -LiteralPath $Path -Force).PSIsContainer) {
        # rd removes directory junctions without entering them and lifts the 260-character limit (see remove-build-tree.ps1).
        if ($IsWindows) { & cmd.exe /d /c rd /s /q "\\?\$Path" }
        if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }
    } else {
        Remove-Item -LiteralPath $Path -Force
    }
}

function Test-Inside([string]$Path, [string]$Root) {
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
    $parent = [IO.Path]::GetDirectoryName($full)
    return $parent -and [String]::Equals($parent.TrimEnd('\', '/'), $Root, [StringComparison]::OrdinalIgnoreCase)
}

# 1. Build trees failed jobs left behind.
if (Test-Path -LiteralPath $buildRoot) {
    $commandLines = @(if ($IsWindows) { Get-CimInstance Win32_Process | Where-Object CommandLine | ForEach-Object { $_.CommandLine.Replace('/', '\') } })
    foreach ($tree in Get-ChildItem -LiteralPath $buildRoot -Directory -Force | Where-Object { $_.Name -match '^\d+$' }) {
        if ($tree.Name -eq $currentJob -or $tree.LinkType -or -not (Test-Inside $tree.FullName $buildRoot)) { continue }
        if (($now - $tree.LastWriteTimeUtc).TotalDays -lt 1) { continue }
        $windowsPath = $tree.FullName.Replace('/', '\')
        if ($commandLines | Where-Object { $_.Contains($windowsPath, [StringComparison]::OrdinalIgnoreCase) }) { continue }
        Remove-Entry $tree.FullName 'leftover build tree'
    }
    # 2. Download caches (not the source mirror).
    foreach ($cache in 'runtime', 'npm') {
        $dir = Join-Path $buildRoot ".cache/$cache"
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        foreach ($file in Get-ChildItem -LiteralPath $dir -File -Recurse -Force -ErrorAction SilentlyContinue) {
            if ($file.LinkType) { continue }
            if (($now - $file.LastWriteTimeUtc).TotalDays -ge 30) { Remove-Entry $file.FullName "unused $cache cache" }
        }
    }
}

# 3. Archived test installers: keep the newest few.
if (Test-Path -LiteralPath $archiveRoot) {
    $archives = @(Get-ChildItem -LiteralPath $archiveRoot -Directory -Force |
        Where-Object { $_.Name -match '-test\.\d{8}\.\d+\.\d+$' -and -not $_.LinkType } |
        Sort-Object LastWriteTimeUtc -Descending)
    foreach ($old in $archives | Select-Object -Skip $KeepArchives) {
        if (Test-Inside $old.FullName $archiveRoot) { Remove-Entry $old.FullName 'old test archive' }
    }
}

# 4. Per-job evidence folders and leftover campus/source snapshots in this checkout.
$local = Join-Path $checkout '.local'
if ((Test-Path -LiteralPath $local) -and -not (Get-Item -LiteralPath $local -Force).LinkType) {
    foreach ($dir in Get-ChildItem -LiteralPath $local -Directory -Force | Where-Object { $_.Name -match '^ci-\d+$' }) {
        if ($dir.Name -eq "ci-$currentJob" -or $dir.LinkType -or -not (Test-Inside $dir.FullName $local)) { continue }
        if (($now - $dir.LastWriteTimeUtc).TotalDays -ge 14) { Remove-Entry $dir.FullName 'old job output' }
    }
    foreach ($dir in Get-ChildItem -LiteralPath $local -Directory -Force | Where-Object { $_.Name -match '^(?:campus|src|update-electron)-' }) {
        if ($dir.LinkType -or -not (Test-Inside $dir.FullName $local)) { continue }
        Remove-Entry $dir.FullName 'leftover campus/source/probe snapshot'
    }
}

# 5. Enough room left for a build? The cached official tree goes first when room is short.
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($buildRoot))
$freeGB = [math]::Round($drive.AvailableFreeSpace / 1GB, 1)
$officialTree = Join-Path $buildRoot '.cache/official-tree'
if ($freeGB -lt $MinFreeGB -and (Test-Path -LiteralPath (Join-Path $officialTree 'dsh'))) {
    $treeLock = $null
    try { $treeLock = [IO.File]::Open((Join-Path $officialTree 'dsh.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { }
    if ($treeLock) {
        try { Remove-Entry (Join-Path $officialTree 'dsh') 'cached official build (disk short of room)' } finally { $treeLock.Dispose() }
        $freeGB = [math]::Round([IO.DriveInfo]::new([IO.Path]::GetPathRoot($buildRoot)).AvailableFreeSpace / 1GB, 1)
    }
}
Write-Host "prune: $freeGB GB free on $($drive.Name)"
if ($freeGB -lt $MinFreeGB) {
    $report = foreach ($place in $buildRoot, $archiveRoot, (Join-Path $buildRoot '.cache'), $local) {
        if (Test-Path -LiteralPath $place) {
            $bytes = (Get-ChildItem -LiteralPath $place -File -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
            "  $place  $([math]::Round($bytes / 1GB, 1)) GB"
        }
    }
    throw "Only $freeGB GB free on $($drive.Name) (need $MinFreeGB GB for a build). Largest places:`n$($report -join "`n")"
}
