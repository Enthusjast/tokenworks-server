#Requires -Version 5.1
param([string]$HomeDirectory, [string]$ElectronDataDirectory)
$ErrorActionPreference = 'Stop'
$editionRoot = Split-Path $PSScriptRoot -Parent
$record = Get-Content -LiteralPath (Join-Path $editionRoot '.local/desktop-build.json') -Raw | ConvertFrom-Json
$env:PATH = "$(Split-Path $record.node -Parent);$(Split-Path $record.pnpm -Parent);$env:PATH"
if (-not $HomeDirectory) { $HomeDirectory = Join-Path $editionRoot '.local/dev-home' }
if (-not $ElectronDataDirectory) { $ElectronDataDirectory = Join-Path $editionRoot '.local/dev-electron' }
$env:DSH_HOME = [IO.Path]::GetFullPath($HomeDirectory)
$env:DSH_DESKTOP_USER_DATA_DIR = [IO.Path]::GetFullPath($ElectronDataDirectory)
$env:DSH_DESKTOP_MAIN_INSPECT_PORT = '19429'
$env:DSH_DESKTOP_RENDERER_DEBUG_PORT = '19422'
$env:DSH_DESKTOP_HOST_INSPECT_PORT = '19430'
$env:DSH_DESKTOP_OPEN_DEVTOOLS = '0'
Remove-Item Env:DSH_DESKTOP_MANDATORY_UPDATE_CONFIG -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& node (Join-Path $PSScriptRoot 'build/configure-desktop-dev.mjs') $env:DSH_HOME $record.campus
if ($LASTEXITCODE -ne 0) { throw 'Isolated campus profile preparation failed' }
& pnpm.cmd --dir $record.upstream run start:desktop
if ($LASTEXITCODE -ne 0) { throw 'Campus Desktop launch failed' }
