#Requires -Version 5.1
param([Parameter(Mandatory=$true)][string]$SourceHome, [Parameter(Mandatory=$true)][string]$DestinationHome)
$ErrorActionPreference = 'Stop'
$running = @(Get-CimInstance Win32_Process | Where-Object {
    $_.Name -match '^(TokenWorks|词元工坊|EduWork|DeepSeek Harness).*\.exe$' -or
    ($_.Name -eq 'electron.exe' -and $_.ExecutablePath -match 'deepseek-harness')
})
if ($running.Count) { throw 'Close old and new TokenWorks desktop applications before importing data' }
$editionRoot = Split-Path $PSScriptRoot -Parent
$record = Get-Content -LiteralPath (Join-Path $editionRoot '.local/desktop-build.json') -Raw | ConvertFrom-Json
& $record.node (Join-Path $PSScriptRoot 'migration/import-legacy-data.mjs') $SourceHome $DestinationHome
if ($LASTEXITCODE -ne 0) { throw 'Legacy import stopped; original data was retained' }
