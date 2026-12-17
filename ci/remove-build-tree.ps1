#Requires -Version 7.0
# Delete one job's build tree under tokenworks-builds. Remove-Item walks the pnpm tree file by file and took 2.8 minutes
# per signed Windows build (job 33314); rd /s /q takes well under a minute. rd removes directory junctions without
# entering them, and the \\?\ prefix lifts the 260-character path limit. Remove-Item stays as the fallback.
param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$BuildRoot)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Path)) { return }
$resolved = (Resolve-Path -LiteralPath $Path).Path.TrimEnd('\', '/')
$parent = [IO.Path]::GetDirectoryName($resolved)
if ($parent) { $parent = $parent.TrimEnd('\', '/') }
$expectedRoot = [IO.Path]::GetFullPath($BuildRoot).TrimEnd('\', '/')
if (-not $parent -or -not [String]::Equals($parent, $expectedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Build cleanup must stay directly inside tokenworks-builds' }
& cmd.exe /d /c rd /s /q "\\?\$resolved"
if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
