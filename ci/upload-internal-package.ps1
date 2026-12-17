#Requires -Version 7.0
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+-test\.\d{8}\.\d+\.\d+$')][string]$Version,
    [switch]$RemoveArchived
)
$ErrorActionPreference = 'Stop'
if ($env:CODESIGN -eq '1') { throw 'Internal packages must be unsigned' }
$archiveRoot = if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } elseif ($IsWindows) { 'C:/tokenworks-releases' } else { Join-Path $HOME 'tokenworks-releases' }
$archiveRootFull = [IO.Path]::GetFullPath($archiveRoot)
$archiveDir = [IO.Path]::GetFullPath((Join-Path $archiveRootFull $Version))
$prefixCheck = $archiveRootFull.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
if (-not $archiveDir.StartsWith($prefixCheck, $comparison)) {
    throw "Archive directory $archiveDir must stay inside $archiveRootFull"
}
$suffix = if ($IsWindows) { 'win-x64-unsigned.exe' } else { 'linux-x86_64-unsigned.AppImage' }
$proxyVars = @('HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy')
$savedProxy = @{}
try {
    # development 身份的包名带 -Dev；nightly 测试身份带 -Nightly；TOKENWORKS_IDENTITY=release 与正式版同名前缀。
    $names = @("TokenWorks-Dev-$Version-$suffix", "TokenWorks-Nightly-$Version-$suffix", "TokenWorks-$Version-$suffix" | Where-Object { Test-Path -LiteralPath (Join-Path $archiveDir $_) })
    if ($names.Count -ne 1) { throw "Expected exactly one archived installer for $Version" }
    $name = $names[0]
    $file = Join-Path $archiveDir $name
    $expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Trim()
    $actual = "$((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant())  $name"
    if ($actual -cne $expected) { throw 'Archived installer differs from its build checksum' }
    if ($IsWindows -and (Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned') {
        throw 'Internal Windows installer must be unsigned'
    }
    # Project Package Registry is on campus: connect directly instead of going through the build proxy.
    foreach ($varName in $proxyVars) {
        $savedProxy[$varName] = [Environment]::GetEnvironmentVariable($varName)
        [Environment]::SetEnvironmentVariable($varName, $null)
    }
    $headers = @{'JOB-TOKEN' = $env:CI_JOB_TOKEN}
    $projectApi = "$env:CI_API_V4_URL/projects/$env:CI_PROJECT_ID"
    $endpoint = "$projectApi/packages/generic/tokenworks-dev/$Version"
    foreach ($path in @($file, "$file.sha256")) {
        $filename = [IO.Path]::GetFileName($path)
        Invoke-RestMethod -Method Put -Uri "$endpoint/$filename" -Headers $headers -InFile $path -ContentType 'application/octet-stream' -TimeoutSec 1800 -NoProxy -StatusCodeVariable status | Out-Null
        if ($status -ne 201) { throw "Package upload returned HTTP $status" }
        Write-Host "Uploaded $filename"
    }
    $packages = @(Invoke-RestMethod -Uri "$projectApi/packages?package_type=generic&package_name=tokenworks-dev&package_version=$Version&order_by=created_at&sort=desc&per_page=20" -Headers $headers -NoProxy)
    $package = $packages | Where-Object { $_.name -eq 'tokenworks-dev' -and $_.version -eq $Version } | Select-Object -First 1
    $link = if ($package -and $package.id) { "$env:CI_PROJECT_URL/-/packages/$($package.id)" } else { "$env:CI_PROJECT_URL/-/packages" }
    New-Item -ItemType Directory -Path .local -Force | Out-Null
    "[$Version]($link) — unsigned internal package; sign in as a project member." | Set-Content .local/internal-package-link.md
    Write-Host "Download: $link"
} finally {
    foreach ($varName in $savedProxy.Keys) {
        [Environment]::SetEnvironmentVariable($varName, $savedProxy[$varName])
    }
    if ($RemoveArchived -and (Test-Path -LiteralPath $archiveDir)) {
        Remove-Item -LiteralPath $archiveDir -Recurse -Force
        Write-Host "Removed temporary archive $archiveDir"
    }
}
