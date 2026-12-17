#Requires -Version 7.0
# Read-only inventory of test build worktrees and archived installers.
$ErrorActionPreference = 'Stop'
$buildRoot = "$env:SystemDrive/tokenworks-builds"
$archiveRoot = if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } else { 'C:\tokenworks-releases' }
$processes = @(Get-CimInstance Win32_Process)
$builds = if (Test-Path -LiteralPath $buildRoot) {
    foreach ($directory in Get-ChildItem -LiteralPath $buildRoot -Directory) {
        $source = Join-Path $directory.FullName 'dsh'
        $active = @($processes | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($directory.FullName, [StringComparison]::OrdinalIgnoreCase) })
        @{
            path = $directory.FullName
            linkType = $directory.LinkType
            children = @(Get-ChildItem -LiteralPath $directory.FullName -Force | ForEach-Object Name)
            processes = @($active | Select-Object ProcessId, Name)
            commit = if (Test-Path -LiteralPath "$source/.git") { & git -C $source rev-parse HEAD } else { $null }
            downloads = Test-Path -LiteralPath "$source/apps/desktop/.desktop-build/downloads"
            installers = @(Get-ChildItem -LiteralPath "$source/apps/desktop/.desktop-build/targets/win-x64/unsigned-artifacts" -Filter '*.exe' -ErrorAction SilentlyContinue | Select-Object Name, Length)
        }
    }
}
$archives = if (Test-Path -LiteralPath $archiveRoot) {
    foreach ($directory in Get-ChildItem -LiteralPath $archiveRoot -Directory -Filter '*-test.*') {
        @{path = $directory.FullName; files = @(Get-ChildItem -LiteralPath $directory.FullName -File | Select-Object Name, Length)}
    }
}
@{builds = @($builds); archives = @($archives); disks = @(Get-PSDrive -PSProvider FileSystem | Select-Object Name, Root, Used, Free)} | ConvertTo-Json -Depth 8
