#Requires -Version 7.0
# 在插有 YubiKey 的办公室 Windows Runner 上给 exe 签名并校验（见 docs/ops/CODESIGN-RUNNER.md）。
# 签名槽（默认 83）的 PIN、触摸策略都是 NEVER，签名无人值守。不用 signtool 直接签：它经 Windows 智能卡驱动，
# 每次都弹 PIN。改为三步：signtool /dg 算摘要 → ci/yubikey-sign.py 直接让 YubiKey 签 → signtool /di 装回，再加时间戳。
# 用法：pwsh ci/codesign.ps1 -Path <文件或目录> [-Recurse]
#       pwsh ci/codesign.ps1 -CheckOnly   只检查 signtool、Python 与槽里的证书是否就绪，不签名（证书过期时仅警告）
#       pwsh ci/codesign.ps1 -ExportCertificate <signer.cer>   核对槽里证书后导出公钥证书，供新底座打包的 DSH_DESKTOP_WINDOWS_CER_FILE
# 新底座（201 起）打包时由官方签名流程逐个文件调用：-Path <文件> -Force -NoTimestamp。
#   -Force：不再检查现有签名，签哪些文件由官方流程决定（它只交来未签名的文件，第三方已签的保留原签名）；
#   -NoTimestamp：只做主签名，时间戳由官方流程随后统一加并校验。
param(
    [string[]]$Path,
    [switch]$Recurse,
    [switch]$CheckOnly,
    [switch]$Force,
    [switch]$NoTimestamp,
    [string]$ExportCertificate
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'Code signing runs on the Windows codesign runner only' }

$thumbprint = $env:CODESIGN_CERT_SHA1
$timestamp = $env:CODESIGN_TIMESTAMP_URL
if ($thumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'CODESIGN_CERT_SHA1 must be the 40-hex certificate thumbprint' }
if (-not $NoTimestamp -and $timestamp -notmatch '^https?://') { throw 'CODESIGN_TIMESTAMP_URL is not set' }

# signtool 来自 Windows SDK；优先最新版本的 x64 工具。
$signtool = $env:SIGNTOOL
if (-not $signtool) {
    $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
        Sort-Object { [version]($_.Directory.Parent.Name) } -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $signtool -or -not (Test-Path -LiteralPath $signtool)) { throw 'signtool.exe not found: install the Windows SDK signing tools or set SIGNTOOL' }

# Python 环境里装 yubikey-manager（见 docs/ops/CODESIGN-RUNNER.md）；-I 不读用户目录与脚本目录里的模块。
$python = if ($env:CODESIGN_PYTHON) { $env:CODESIGN_PYTHON } else { 'C:\tools\yubikey-sign\Scripts\python.exe' }
if (-not (Test-Path -LiteralPath $python)) { throw "Python for YubiKey signing not found: $python (set CODESIGN_PYTHON)" }
$slot = if ($env:CODESIGN_PIV_SLOT) { $env:CODESIGN_PIV_SLOT } else { '83' }
$helper = Join-Path $PSScriptRoot 'yubikey-sign.py'
$work = Join-Path ([IO.Path]::GetTempPath()) "tokenworks-codesign-$PID"
New-Item -ItemType Directory -Force -Path $work | Out-Null
$certFile = Join-Path $work 'signer.cer'

# 摘要与导出的证书放在临时目录，结束时删除。
try {
    # 先核对槽里证书的指纹并导出：签错槽或换了钥匙都在这里停下。
    & $python -I $helper --slot $slot --sha1 $thumbprint --export-cert $certFile
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($certFile)
    Write-Host "Certificate: $($cert.Subject) (expires $($cert.NotAfter.ToString('yyyy-MM-dd')))"
    Write-Host "signtool:    $signtool"
    if ($ExportCertificate) {
        Copy-Item -LiteralPath $certFile -Destination $ExportCertificate -Force
        Write-Host "Exported signer certificate to $ExportCertificate"
        return
    }
    if ($CheckOnly) {
        if ($cert.NotAfter -lt (Get-Date)) { Write-Warning "Certificate expired on $($cert.NotAfter): renew it before signing releases" }
        Write-Host 'Codesign runner is ready (check only, nothing signed)'
        return
    }
    if ($cert.NotAfter -lt (Get-Date)) { throw "Certificate expired on $($cert.NotAfter)" }
    if (-not $Path) { throw 'Pass -Path with the files to sign' }

    # 只签 exe：安装程序与应用可执行文件决定“发布者”显示和 Defender 信誉；dll 仅在智能应用控制等策略下才需要。
    $files = @(foreach ($item in $Path) {
        $resolved = Get-Item -LiteralPath $item
        if ($resolved.PSIsContainer) {
            Get-ChildItem -LiteralPath $resolved.FullName -File -Recurse:$Recurse | Where-Object { $_.Extension -eq '.exe' }
        } else { $resolved }
    })
    # 已有有效签名的第三方 exe（如 node.exe）保持原签名。
    if (-not $Force) { $files = @($files | Where-Object { (Get-AuthenticodeSignature -LiteralPath $_.FullName).Status -ne 'Valid' }) }
    if (-not $files) { Write-Host 'All executables are already signed'; return }

    $started = Get-Date
    Write-Host "Signing $($files.Count) file(s)."
    # 每个文件一个摘要目录：/dg 按文件名输出 <名>.dig 与 <名>.p7u，不同目录下的同名 exe 不能共用目录。
    $jobs = for ($i = 0; $i -lt $files.Count; $i++) {
        $dir = Join-Path $work $i
        New-Item -ItemType Directory -Path $dir | Out-Null
        # signtool 即使加 /q 也会输出几行；送到日志，不能混进 $jobs。
        & $signtool sign /dg $dir /fd sha256 /f $certFile /q $files[$i].FullName | Out-Host
        [pscustomobject]@{ File = $files[$i].FullName; Dir = $dir; Digest = Join-Path $dir "$($files[$i].Name).dig" }
    }
    & $python -I $helper --slot $slot --sha1 $thumbprint --export-cert $certFile @($jobs.Digest)
    foreach ($job in $jobs) { & $signtool sign /di $job.Dir /q $job.File }
    if ($NoTimestamp) {
        Write-Host "Signed $($files.Count) file(s) without timestamp in $([Math]::Round(((Get-Date) - $started).TotalSeconds, 1)) s"
        return
    }
    # /tr + /td 为 RFC 3161 时间戳，证书过期后已签文件仍有效。分批调用，避免命令行过长。
    $batch = 50
    for ($i = 0; $i -lt $files.Count; $i += $batch) {
        $chunk = @($files[$i..([Math]::Min($i + $batch, $files.Count) - 1)].FullName)
        & $signtool timestamp /tr $timestamp /td sha256 /q @chunk
    }
    for ($i = 0; $i -lt $files.Count; $i += $batch) {
        $chunk = @($files[$i..([Math]::Min($i + $batch, $files.Count) - 1)].FullName)
        & $signtool verify /pa /q @chunk
    }
    $seconds = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    Write-Host "Signed and verified $($files.Count) file(s) in $seconds s"
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
