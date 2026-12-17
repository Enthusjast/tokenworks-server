#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Prepare a Windows machine as a TokenWorks GitLab Runner (shell executor, pwsh).
  ASCII only on purpose: Windows PowerShell 5.1 misreads UTF-8 without BOM.

.DESCRIPTION
  Installs the build toolchain (direct downloads, no winget): Git, PowerShell 7, Node.js 24.24.0 (same as desktop.lock.json; for the check job;
  desktop builds download the Node pinned in desktop.lock.json themselves),
  Visual Studio 2022 Build Tools (x64 C++ tools and redistributables), the .NET 10 SDK and GitLab Runner.
  The .NET SDK builds the official Computer Use helper (dotnet publish in the Windows package; without it the
  test package fails) and the Computer Use animator (skipped without it: no window border or pointer). Enables long paths
  (the official pnpm tree is deep) and excludes the build folders from Defender (a signed build took 52 instead of
  28 minutes while Defender scanned them, and once quarantined a freshly built file).

  Two roles (docs/official-desktop/CI-STRATEGY.md):
    dev       merge request checks and unsigned test builds. Holds no release credentials: no rclone remote,
              no signing key. Register with tags windows,tokenworks,dev and Protected unchecked.
    codesign  the office signing machine. Also installs rclone (configure the remote yourself) and needs the
              YubiKey setup in docs/ops/CODESIGN-RUNNER.md. Register with tags windows,tokenworks,codesign and
              Protected checked.
  For both: do not run untagged jobs; lock the runner to the current project.

  The runner runs as the logged-in user in a desktop session (started by a logon task), not as a
  service: the last build step launches the app for acceptance and needs a GUI session. Enable auto-logon.

  The runner token is asked for when the script starts (hidden input); never commit it. It reaches
  gitlab-runner through the CI_SERVER_TOKEN environment variable, not its command line (audit 2026-11-24 L21).

.PARAMETER RunnerToken
  Optional. The glrt- token from git.ustc.edu.cn project > Settings > CI/CD > Runners > New project runner.
  Tags and Protected are chosen on that page (see the roles above). Leave it out to be prompted instead:
  a parameter stays in the shell history.

.PARAMETER Role
  dev (default) or codesign.

.PARAMETER BuildRoot
  Folder for desktop build trees, excluded from Defender and saved as TOKENWORKS_BUILD_ROOT.
  Default D:\tokenworks-builds when a D: drive exists, otherwise C:\tokenworks-builds.

.PARAMETER Proxy
  Optional HTTP proxy for GitHub, npm and Electron downloads, e.g. http://proxy.example:3128.

.PARAMETER DotnetChannel
  .NET SDK channel; the official desktop build uses 10.0. The latest SDK of the channel is installed.

.EXAMPLE
  Set-ExecutionPolicy -Scope Process Bypass -Force
  .\setup-windows-runner.ps1 -Role dev -Proxy http://proxy.example:3128
  (The first line lets this unsigned script run in this window only.)
#>
param(
    [string]$RunnerToken = '',
    [ValidateSet('dev', 'codesign')][string]$Role = 'dev',
    [string]$BuildRoot = $(if (Test-Path 'D:\') { 'D:\tokenworks-builds' } else { 'C:\tokenworks-builds' }),
    [string]$GitLabUrl = 'https://git.ustc.edu.cn',
    [string]$Proxy = '',
    [string]$RunnerRoot = 'C:\gitlab-runner',
    [string]$NodeVersion = '24.24.0',
    [string]$DotnetChannel = '10.0'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 does not enable TLS 1.2 by default; GitHub and nodejs.org require it.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
# Installers placed in C:\tools\downloads (same file name as the URL) are used instead of downloading.
$LocalDownloads = 'C:\tools\downloads'
function Download($url, $path) {
    $local = Join-Path $LocalDownloads (Split-Path $url -Leaf)
    if (Test-Path $local) { Write-Host "Using $local"; Copy-Item $local $path -Force; return $true }
    Write-Host "Downloading $url"
    $req = @{ Uri = $url; OutFile = $path; UseBasicParsing = $true }
    if ($Proxy) { $req.Proxy = $Proxy }
    Invoke-WebRequest @req
    return $false
}
function Download-Text($url) {
    $req = @{ Uri = $url; UseBasicParsing = $true }
    if ($Proxy) { $req.Proxy = $Proxy }
    $content = (Invoke-WebRequest @req).Content
    if ($content -is [byte[]]) {
        if ($content.Length -ge 2 -and $content[0] -eq 0xFF -and $content[1] -eq 0xFE) {
            return [Text.Encoding]::Unicode.GetString($content, 2, $content.Length - 2)
        }
        return [Text.Encoding]::UTF8.GetString($content)
    }
    return [string]$content
}
function Get-LocalSha256($fileName) {
    $sidecar = Join-Path $LocalDownloads "$fileName.sha256"
    if (-not (Test-Path $sidecar)) { return $null }
    $line = (Get-Content -LiteralPath $sidecar -Raw).Trim()
    if ($line -match '^([0-9a-fA-F]{64})\b') { return $Matches[1] }
    throw "Invalid local SHA-256 sidecar: $sidecar"
}
function Assert-Sha256($path, $expected, $label) {
    if (-not $expected -or $expected -notmatch '^[0-9a-fA-F]{64}$') { throw "Missing or invalid SHA-256 for $label" }
    $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected.ToLowerInvariant()) { throw "SHA-256 mismatch for $label (expected $expected, got $actual)" }
}
function Assert-Authenticode($path, $label) {
    $sig = Get-AuthenticodeSignature -LiteralPath $path
    if ($sig.Status -ne 'Valid') { throw "Authenticode verification failed for ${label}: $($sig.Status)" }
}
function Add-MachinePath($dir) {
    $path = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    if (($path -split ';') -notcontains $dir) { [Environment]::SetEnvironmentVariable('Path', "$dir;$path", 'Machine') }
    $env:Path = "$dir;$env:Path"
}

if ($Proxy) {
    Step "Proxy $Proxy"
    foreach ($name in 'HTTP_PROXY', 'HTTPS_PROXY') { [Environment]::SetEnvironmentVariable($name, $Proxy, 'Machine') }
    [Environment]::SetEnvironmentVariable('NO_PROXY', 'localhost,127.0.0.1,git.ustc.edu.cn,.ustc.edu.cn', 'Machine')
    $env:HTTP_PROXY = $Proxy; $env:HTTPS_PROXY = $Proxy
}

# No winget: it is missing or unusable on Windows Server and elevated Administrator sessions.
function Latest-GitHubAsset($repo, $pattern) {
    $args = @{ Uri = "https://api.github.com/repos/$repo/releases/latest"; UseBasicParsing = $true; Headers = @{ 'User-Agent' = 'tokenworks-setup' } }
    if ($Proxy) { $args.Proxy = $Proxy }
    $asset = (Invoke-RestMethod @args).assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
    if (-not $asset) { throw "No release asset matching $pattern in $repo" }
    return $asset.browser_download_url
}

Step 'Git'
if (Get-Command git -ErrorAction SilentlyContinue) { Write-Host "Git already installed: $((git --version))" }
else {
    $gitExe = Join-Path $env:TEMP 'git-setup.exe'
    $null = Download (Latest-GitHubAsset 'git-for-windows/git' '^Git-[\d.]+-64-bit\.exe$') $gitExe
    Assert-Authenticode $gitExe 'Git installer'
    $gitProc = Start-Process $gitExe -Wait -PassThru -ArgumentList '/VERYSILENT', '/NORESTART', '/NOCANCEL', '/SP-'
    if ($gitProc.ExitCode -ne 0) { throw "Git install failed: $($gitProc.ExitCode)" }
    Add-MachinePath 'C:\Program Files\Git\cmd'
}
# The check job's tests run bash; Git's cmd folder alone does not put it on PATH.
$gitBin = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) 'bin'
if (-not (Test-Path (Join-Path $gitBin 'bash.exe'))) { throw "bash.exe not found in $gitBin" }
Add-MachinePath $gitBin

Step 'PowerShell 7'
if (Test-Path 'C:\Program Files\PowerShell\7\pwsh.exe') { Write-Host 'PowerShell 7 already installed' }
else {
    # PowerShell 7.7 stopped publishing an MSI; the x64 ZIP unpacked to the usual folder works the same.
    $pwshZip = Join-Path $env:TEMP 'PowerShell-7-win-x64.zip'
    $localZip = Get-ChildItem $LocalDownloads -Filter 'PowerShell-7*-win-x64.zip' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($localZip) {
        Write-Host "Using $($localZip.FullName)"
        Copy-Item $localZip.FullName $pwshZip -Force
        $localHash = Get-LocalSha256 $localZip.Name
        if ($localHash) { Assert-Sha256 $pwshZip $localHash $localZip.Name }
    }
    else {
        $pwshUrl = Latest-GitHubAsset 'PowerShell/PowerShell' '^PowerShell-7[\d.]+-win-x64\.zip$'
        $pwshZipName = Split-Path $pwshUrl -Leaf
        $null = Download $pwshUrl $pwshZip
        $pwshSumsUrl = $pwshUrl -replace '[^/]+$', 'hashes.sha256'
        $pwshSums = Download-Text $pwshSumsUrl
        $pwshHash = ($pwshSums -split "`r?`n" | Where-Object { $_ -match "^([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($pwshZipName))$" } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
        Assert-Sha256 $pwshZip $pwshHash $pwshZipName
    }
    $pwshStage = Join-Path $env:TEMP "pwsh-stage-$PID"
    Remove-Item -Recurse -Force $pwshStage -ErrorAction SilentlyContinue
    try {
        Expand-Archive $pwshZip -DestinationPath $pwshStage -Force
        $stagedExe = Join-Path $pwshStage 'pwsh.exe'
        if (-not (Test-Path $stagedExe)) { throw 'PowerShell 7 ZIP did not contain pwsh.exe' }
        Assert-Authenticode $stagedExe 'PowerShell 7'
        Remove-Item -Recurse -Force 'C:\Program Files\PowerShell\7' -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force -Path 'C:\Program Files\PowerShell' | Out-Null
        Move-Item $pwshStage 'C:\Program Files\PowerShell\7'
    } finally {
        Remove-Item -Recurse -Force $pwshStage -ErrorAction SilentlyContinue
    }
}
Add-MachinePath 'C:\Program Files\PowerShell\7'

Step "Node.js $NodeVersion (pinned, unpacked to C:\tools\node)"
$tools = 'C:\tools'; New-Item -ItemType Directory -Force -Path $tools | Out-Null
$nodeZipName = "node-v$NodeVersion-win-x64.zip"
$nodeZip = Join-Path $env:TEMP $nodeZipName
$null = Download "https://nodejs.org/dist/v$NodeVersion/$nodeZipName" $nodeZip
# A copy placed in C:\tools\downloads is checked too: against its .sha256 sidecar, or else the official SHASUMS256.txt
# (audit 2026-12-12 S-4). No checksum at all stops the script.
$nodeHash = Get-LocalSha256 $nodeZipName
if (-not $nodeHash) {
    $nodeSums = Download-Text "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt"
    $nodeHash = ($nodeSums -split "`r?`n" | Where-Object { $_ -match "^([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($nodeZipName))$" } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
}
Assert-Sha256 $nodeZip $nodeHash $nodeZipName
Remove-Item -Recurse -Force (Join-Path $tools 'node') -ErrorAction SilentlyContinue
Expand-Archive $nodeZip -DestinationPath $tools -Force
Rename-Item (Join-Path $tools "node-v$NodeVersion-win-x64") 'node'
Add-MachinePath (Join-Path $tools 'node')

if ($Role -eq 'codesign') {
Step 'rclone (uploads installers to the USTC cloud drive, unpacked to C:\tools\rclone)'
$rcloneZip = Join-Path $env:TEMP 'rclone-windows-amd64.zip'
$localRclone = Get-ChildItem $LocalDownloads -Filter 'rclone-*-windows-amd64.zip' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($localRclone) {
    Write-Host "Using $($localRclone.FullName)"
    Copy-Item $localRclone.FullName $rcloneZip -Force
    $localRcloneHash = Get-LocalSha256 $localRclone.Name
    if ($localRcloneHash) { Assert-Sha256 $rcloneZip $localRcloneHash $localRclone.Name }
}
else {
    $rcloneVerLine = (Download-Text 'https://downloads.rclone.org/version.txt').Trim()
    if ($rcloneVerLine -notmatch '^rclone\s+(v[\d.]+)$') { throw "Unexpected rclone version.txt: $rcloneVerLine" }
    $rcloneVer = $Matches[1]
    $rcloneZipName = "rclone-$rcloneVer-windows-amd64.zip"
    $null = Download "https://downloads.rclone.org/$rcloneVer/$rcloneZipName" $rcloneZip
    $rcloneSums = Download-Text "https://downloads.rclone.org/$rcloneVer/SHA256SUMS"
    $rcloneHash = ($rcloneSums -split "`r?`n" | Where-Object { $_ -match "^([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($rcloneZipName))$" } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
    Assert-Sha256 $rcloneZip $rcloneHash $rcloneZipName
}
$rcloneStage = Join-Path $env:TEMP "rclone-stage-$PID"
Remove-Item -Recurse -Force $rcloneStage -ErrorAction SilentlyContinue
try {
    Expand-Archive $rcloneZip -DestinationPath $rcloneStage -Force
    New-Item -ItemType Directory -Force -Path (Join-Path $tools 'rclone') | Out-Null
    Get-ChildItem $rcloneStage -Recurse -Filter rclone.exe | Select-Object -First 1 | Copy-Item -Destination (Join-Path $tools 'rclone') -Force
} finally {
    Remove-Item -Recurse -Force $rcloneStage -ErrorAction SilentlyContinue
}
Add-MachinePath (Join-Path $tools 'rclone')
# The WebDAV remote "ustcpan" holds a password: configure it yourself with `rclone config` as this account.
}

Step 'Visual Studio 2022 Build Tools (x64 C++ and redistributables, about 10 minutes)'
$vsExe = Join-Path $env:TEMP 'vs_BuildTools.exe'
$null = Download 'https://aka.ms/vs/17/release/vs_BuildTools.exe' $vsExe
Assert-Authenticode $vsExe 'Visual Studio Build Tools installer'
$vs = Start-Process $vsExe -Wait -PassThru -ArgumentList '--quiet', '--wait', '--norestart', '--nocache',
    '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended', '--add', 'Microsoft.VisualStudio.Component.VC.Redist.14.Latest'
if ($vs.ExitCode -notin 0, 3010) { throw "Build Tools install failed: $($vs.ExitCode)" }

Step ".NET $DotnetChannel SDK (official Computer Use helper and animator)"
$dotnetExe = 'C:\Program Files\dotnet\dotnet.exe'
$dotnetSdks = if (Test-Path $dotnetExe) { @(& $dotnetExe --list-sdks | Where-Object { $_ -match "^$([regex]::Escape($DotnetChannel))\." }) } else { @() }
if ($dotnetSdks.Count) { Write-Host ".NET SDK already installed: $($dotnetSdks -join '; ')" }
else {
    # aka.ms serves the latest SDK of the channel; the installer must carry a valid Microsoft signature.
    $dotnetSetup = Join-Path $env:TEMP 'dotnet-sdk-win-x64.exe'
    $null = Download "https://aka.ms/dotnet/$DotnetChannel/dotnet-sdk-win-x64.exe" $dotnetSetup
    Assert-Authenticode $dotnetSetup '.NET SDK installer'
    $dotnetSigner = (Get-AuthenticodeSignature -LiteralPath $dotnetSetup).SignerCertificate.Subject
    if ($dotnetSigner -notmatch '\bO=Microsoft Corporation\b') { throw "Unexpected .NET SDK installer signer: $dotnetSigner" }
    $dotnetProc = Start-Process $dotnetSetup -Wait -PassThru -ArgumentList '/install', '/quiet', '/norestart'
    if ($dotnetProc.ExitCode -notin 0, 3010) { throw ".NET SDK install failed: $($dotnetProc.ExitCode)" }
    $dotnetSdks = @(& $dotnetExe --list-sdks | Where-Object { $_ -match "^$([regex]::Escape($DotnetChannel))\." })
    if (-not $dotnetSdks.Count) { throw ".NET $DotnetChannel SDK not found after install" }
    Write-Host ".NET SDK installed: $($dotnetSdks -join '; ')"
}
Add-MachinePath 'C:\Program Files\dotnet'
[Environment]::SetEnvironmentVariable('DOTNET_CLI_TELEMETRY_OPTOUT', '1', 'Machine')

Step 'Long paths (Windows and Git)'
New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force | Out-Null
& (Get-Command git).Source config --system core.longpaths true
if ($LASTEXITCODE -ne 0) { throw 'git config core.longpaths failed' }

Step "Build folder $BuildRoot (Defender exclusion, TOKENWORKS_BUILD_ROOT)"
New-Item -ItemType Directory -Force -Path $BuildRoot, (Join-Path $RunnerRoot 'builds') | Out-Null
Add-MpPreference -ExclusionPath $BuildRoot, (Join-Path $RunnerRoot 'builds')
[Environment]::SetEnvironmentVariable('TOKENWORKS_BUILD_ROOT', $BuildRoot, 'Machine')

Step 'GitLab Runner'
New-Item -ItemType Directory -Force -Path $RunnerRoot | Out-Null
$runner = Join-Path $RunnerRoot 'gitlab-runner.exe'
$runnerTemp = Join-Path $env:TEMP 'gitlab-runner-windows-amd64.exe'
$runnerFromLocal = Download 'https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest/binaries/gitlab-runner-windows-amd64.exe' $runnerTemp
$runnerHash = Get-LocalSha256 'gitlab-runner-windows-amd64.exe'
if (-not $runnerHash -and -not $runnerFromLocal) {
    $runnerSums = Download-Text 'https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest/release.sha256'
    $runnerHash = ($runnerSums -split "`r?`n" | Where-Object { $_ -match '^([0-9a-fA-F]{64})\s+\*?binaries/gitlab-runner-windows-amd64\.exe$' } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
}
if ($runnerHash -or -not $runnerFromLocal) { Assert-Sha256 $runnerTemp $runnerHash 'gitlab-runner-windows-amd64.exe' }
Copy-Item -LiteralPath $runnerTemp -Destination $runner -Force
if (-not $RunnerToken) {
    $secure = Read-Host 'Paste the glrt- runner token' -AsSecureString
    $RunnerToken = [Net.NetworkCredential]::new('', $secure).Password
}
if ($RunnerToken -notmatch '^glrt-') { throw 'The runner token should start with glrt-' }
# gitlab-runner reads --token from CI_SERVER_TOKEN; an environment variable is not visible in the process list.
$env:CI_SERVER_TOKEN = $RunnerToken
& $runner register --non-interactive --url $GitLabUrl `
    --executor shell --shell pwsh --builds-dir (Join-Path $RunnerRoot 'builds') --cache-dir (Join-Path $RunnerRoot 'cache') `
    --config (Join-Path $RunnerRoot 'config.toml')
$registered = $LASTEXITCODE
Remove-Item Env:CI_SERVER_TOKEN -ErrorAction SilentlyContinue
$RunnerToken = $null
if ($registered -ne 0) { throw 'Runner registration failed' }

Step 'Start the runner in the desktop session at logon (scheduled task)'
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute $runner -Argument "run --working-directory `"$RunnerRoot`" --config `"$RunnerRoot\config.toml`"" -WorkingDirectory $RunnerRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'GitLab Runner (TokenWorks)' -Action $action -Trigger $trigger -Settings $settings -User $user -RunLevel Limited -Force | Out-Null

Write-Host "`nDone. Next:" -ForegroundColor Green
Write-Host "  1. Enable auto-logon for $user (netplwiz or Sysinternals Autologon); turn off lock screen and sleep."
Write-Host "  2. Sign in again and check that the runner shows online in GitLab."
if ($Role -eq 'dev') { Write-Host "  3. Push a branch and open a merge request to dev: its check job should run on this runner." }
else { Write-Host "  3. Finish docs/ops/CODESIGN-RUNNER.md, then run a signing rehearsal on dev (BUILD_RELEASE_DESKTOP=1)." }
