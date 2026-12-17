#Requires -Version 7.0
<#
.SYNOPSIS
  Upload the built installers to the USTC cloud drive with rclone (WebDAV).

  Installers exceed the git.ustc.edu.cn artifact limit, so CI keeps only small files as
  artifacts and puts installers under <remote>:TokenWorks/<version>/.
  The remote (default "ustcpan", override with RCLONE_REMOTE) must already be configured
  on the runner by its operator; this script never handles the password.
  Skips with a warning when rclone or the remote is missing.

  Published files are immutable (audit 11-28 N2): the share links in the update map resolve by path,
  so replacing TokenWorks/<version>/<file> would silently change what every download entry serves.
  A file that is already in the cloud folder is never uploaded again: identical bytes are skipped
  (re-running the job is safe), different bytes stop the job and are left for the owner to handle by
  hand. New uploads use rclone --immutable, and every file is read back after the upload.
#>
param([Parameter(Mandatory)][string]$Output, [switch]$ArchiveOnly, [switch]$RequireUpload)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$remote = if ($env:RCLONE_REMOTE) { $env:RCLONE_REMOTE } else { 'ustcpan' }
$publish = Join-Path $Output 'publish'
$version = (Get-Content (Join-Path $Output 'version.txt') -Raw).Trim()

# EduWork ships the Windows installer as <name>-<version>-windows-x64-setup.zip holding <name>-Setup.exe,
# plus the electron.zip payload embedded in it. Publish the Setup.exe (checked against the extractor
# receipt) with its own .sha256 instead of the setup.zip wrapper, named with the version
# (TokenWorks-<version>-windows-x64-setup.exe) so downloads of different releases stay distinguishable.
foreach ($zip in Get-ChildItem $publish -File -Filter '*-windows-x64-setup.zip') {
    $receipt = Get-Content -LiteralPath "$($zip.FullName).json" -Raw | ConvertFrom-Json
    $exeName = "TokenWorks-$version-windows-x64-setup.exe"
    $exe = Join-Path $publish $exeName
    $zipFile = [IO.Compression.ZipFile]::OpenRead($zip.FullName)
    try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zipFile.GetEntry($receipt.extractor.name), $exe, $true) } finally { $zipFile.Dispose() }
    $hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -cne $receipt.extractor.sha256) { throw "$($receipt.extractor.name) differs from its receipt" }
    "$hash  $exeName" | Set-Content -LiteralPath "$exe.sha256" -Encoding ascii -NoNewline
    Write-Host "Extracted $($receipt.extractor.name) as $exeName (SHA256 $hash)"
}

# The runner cleans the project directory (git clean -ffdx) at the start of every job, which
# would delete out/. Keep a copy of each release outside it (RELEASE_ARCHIVE overrides the root).
$archiveRoot = if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } elseif ($IsWindows) { 'C:\tokenworks-releases' } else { Join-Path $HOME 'tokenworks-releases' }
$archive = Join-Path $archiveRoot $version
New-Item -ItemType Directory -Path $archive -Force | Out-Null
# Keep what was published plus receipts, not the setup.zip wrapper (the exe is extracted from it).
Get-ChildItem $publish -File | Where-Object { $_.Name -notlike '*-setup.zip*' -and $_.Name -notlike '*-electron.dmg*' -and ($_.Extension -in '.zip', '.exe', '.dmg', '.msi', '.sha256', '.json', '.delta' -or $_.Name -match '\.AppImage(\.zsync)?(\.sha256)?$') } | Copy-Item -Destination $archive -Force
Write-Host "Kept a copy in $archive"
if ($ArchiveOnly) { return }

# The runner is a logon task and keeps the PATH it started with; also look in C:\tools\rclone directly.
$rclone = (Get-Command rclone -ErrorAction SilentlyContinue)?.Source
if (-not $rclone -and $IsWindows) { $rclone = (Get-ChildItem 'C:\tools\rclone' -Recurse -Filter rclone.exe -ErrorAction SilentlyContinue | Select-Object -First 1)?.FullName }
if (-not $rclone) {
    if ($RequireUpload) { throw 'rclone not found; test package was not uploaded' }
    Write-Warning 'rclone not found; installers stay on the runner'; exit 0
}
Write-Host "rclone: $rclone"
function rclone { & $rclone @args }
$remotes = & rclone listremotes
if ($remotes -notcontains "${remote}:") {
    if ($RequireUpload) { throw "rclone remote '$remote' is not configured" }
    Write-Warning "rclone remote '$remote' is not configured; installers stay on the runner"; exit 0
}

# The Windows *-electron.zip and the macOS *-macos-<arch>.zip (with their .sha256) are online-update payloads:
# uploaded for the update source, not linked on the release page. On macOS the core also leaves an unsigned *-electron.dmg; only the signed
# DMG from release-macos-local.sh is published.
$files = Get-ChildItem $publish -File | Where-Object { ($_.Extension -in '.exe', '.dmg', '.msi' -or $_.Name -match '\.(exe|dmg|msi)\.sha256$' -or $_.Name -match '-windows-x64-electron\.zip(\.sha256)?$' -or $_.Name -match '-macos-(arm64|x64)\.zip(\.sha256)?$' -or $_.Name -match '-mac-(arm64|x64)\.zip(\.sha256|\.blockmap)?$' -or $_.Name -match '-win-x64\.exe\.blockmap$' -or $_.Name -match '\.AppImage(\.zsync)?(\.sha256)?$' -or $_.Name -match '\.(delta|delta\.zip)(\.sha256)?$') -and $_.Name -notlike '*-electron.dmg*' }
if (-not $files) { throw "No installers in $publish" }
$nightly = $version -match '^0\.(2\.2\d\d|3\.[1-9]\d*)-nightly\.\d{8}\.[1-9]\d*$'
$folder = if ($nightly) { 'TokenWorks-nightly' } else { 'TokenWorks' }
$target = "${remote}:${folder}/$version/"
Write-Host "Uploading $($files.Count) file(s) to $target"
function Stop-Published([string]$name, [string]$detail) {
    throw ("$name is already published at $target and differs from this build ($detail). " +
        'CI never replaces a published file: the public download links point at this path. ' +
        'The owner must compare the two by hand (docs/official-desktop/CICD.md, section on published cloud files); ' +
        'new bytes go out under a new version.')
}
# SHA-256 of a file in the cloud folder, read back in full; $null when it cannot be read.
function Get-CloudSha256([string]$name) {
    try { $line = (& rclone hashsum sha256 --download "$target$name") -join ' ' } catch { return $null }
    if ($LASTEXITCODE -ne 0) { return $null }
    $value = ($line.Trim() -split '\s+')[0]
    if ($value -match '^[0-9a-f]{64}$') { $value } else { $null }
}
# The cloud drive is on campus: connect directly, not through the build proxy.
$saved = @{}
foreach ($name in 'HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy') { $saved[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name, $null) }
try {
    # What is already in the folder (a re-run, or a Mac package uploaded from the owner's machine). A listing
    # failure (folder not created yet) means nothing is there; --immutable below still refuses to replace a file.
    $existing = @()
    try { $existing = @(& rclone lsf --files-only $target 2>$null) } catch { $existing = @() }
    foreach ($file in $files) {
        $expected = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($existing -ccontains $file.Name) {
            $published = Get-CloudSha256 $file.Name
            if ($published -cne $expected) { Stop-Published $file.Name "cloud SHA-256 $(if ($published) { $published } else { 'unreadable' }), local $expected" }
            Write-Host "$($file.Name) is already published with the same content; not uploaded again"
            continue
        }
        # --immutable: rclone refuses to modify a file that appeared in the meantime. No --ignore-times: that
        # forced the overwrite of .sha256 files before 11-28 and must not come back.
        try { & rclone copy $file.FullName $target --immutable --stats 30s --stats-one-line -v }
        catch {
            # A file with this name may have appeared during this job: report it as published, not as a network error.
            $published = Get-CloudSha256 $file.Name
            if ($published -and $published -cne $expected) { Stop-Published $file.Name "appeared during this job; cloud SHA-256 $published, local $expected" }
            if (-not $published) { throw "Uploading $($file.Name) to $target failed: $($_.Exception.Message)" }
        }
        # Read every file back: a truncated upload, or a file that rclone skipped because one of the same size
        # was already there, must not be linked from the release page.
        if ($file.Extension -eq '.sha256') {
            $actual = (& rclone cat "$target$($file.Name)") -join "`n"
            $local = [IO.File]::ReadAllText($file.FullName)
            if ($actual.Trim() -cne $local.Trim()) { Stop-Published $file.Name 'checksum file text differs' }
        } else {
            $actual = Get-CloudSha256 $file.Name
            if (-not $actual) { throw "Could not read back $($file.Name) from the cloud" }
            if ($actual -cne $expected) { Stop-Published $file.Name "cloud SHA-256 $actual, local $expected" }
        }
    }
    & rclone ls $target
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
}
