#Requires -Version 7.0
# 新底座（0.2.201 起）Windows 正式版：在插着 YubiKey 的办公室签名 Runner 上整包构建，打包过程中逐个文件签名
# （官方签名流程调用 ci/codesign.ps1 -Force -NoTimestamp，时间戳与校验由官方流程完成）。见 docs/official-desktop/CICD.md「正式版」。
# 版本：标签流水线用 productVersion；受保护 dev 上设 BUILD_RELEASE_DESKTOP=1 的演练出
# <productVersion>-test.<日期>.<流水线>.<作业> 的签名演练包，只归档、不发布。
# 产物归档到 Runner 的 tokenworks-releases/<版本>/；上传云盘、写更新源由发布脚本完成。
param(
    [Parameter(Mandatory)][string]$Output,
    [string]$BuildRoot = "$env:SystemDrive/tokenworks-builds",
    [string]$ArchiveRoot = $(if ($env:RELEASE_ARCHIVE) { $env:RELEASE_ARCHIVE } else { "$env:SystemDrive/tokenworks-releases" })
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (-not $IsWindows) { throw 'Windows releases build on the Windows codesign runner only' }
$root = Split-Path $PSScriptRoot -Parent
$Output = [IO.Path]::GetFullPath($Output)
$version = (Get-Content (Join-Path $root 'desktop.lock.json') -Raw | ConvertFrom-Json).productVersion
if ($version -notmatch '^0\.(2\.2\d\d|3\.[1-9]\d*)$') { throw "desktop.lock.json productVersion $version is not a new-base release" }
if ($env:CI_COMMIT_TAG -and $env:CI_COMMIT_TAG -ne "v$version") { throw "Tag $env:CI_COMMIT_TAG does not match productVersion $version" }
if ($env:CI_JOB_ID -notmatch '^\d+$') { throw 'CI_JOB_ID must be a numeric job id' }
$nightly = !$env:CI_COMMIT_TAG -and $env:CI_PIPELINE_SOURCE -eq 'schedule' -and $env:BUILD_NIGHTLY_DESKTOP -eq '1'
$buildVersion = if ($env:CI_COMMIT_TAG) { $version } elseif ($nightly) {
    Push-Location $root
    try { & node --input-type=module -e 'import { desktopUpdateConfig, nightlyBuildVersion } from "./tools/build/desktop-identity.mjs"; desktopUpdateConfig("nightly"); console.log(nightlyBuildVersion(process.argv[1]))' $version }
    finally { Pop-Location }
} else {
    if ($env:BUILD_RELEASE_DESKTOP -ne '1') { throw 'Signed builds without a release tag are rehearsals: set BUILD_RELEASE_DESKTOP=1' }
    "$version-test.$([DateTime]::UtcNow.ToString('yyyyMMdd')).$env:CI_PIPELINE_IID.$env:CI_JOB_ID"
}
$updates = Get-Content (Join-Path $root 'edition/publisher/desktop-updates.json') -Raw | ConvertFrom-Json

# 学校真实 OIDC 客户端 ID 不进安装包，只经签名配置下发；正式构建绝不复用校园插件构建缓存。
Remove-Item Env:TOKENWORKS_CLIENT_ID, Env:TOKENWORKS_CAMPUS_BUILD_CACHE -ErrorAction SilentlyContinue
$env:TOKENWORKS_RELEASE = '1'
$env:TOKENWORKS_IDENTITY = if ($nightly) { 'nightly' } else { 'release' }
$artifact = if ($nightly) { 'TokenWorks-Nightly' } else { 'TokenWorks' }
$env:TOKENWORKS_UPDATE_BASE_URL = $updates.baseURL
$env:TOKENWORKS_WINDOWS_SIGN_SCRIPT = Join-Path $PSScriptRoot 'codesign.ps1'
if (-not $env:DSH_DESKTOP_WINDOWS_SIGNTOOL) {
    $env:DSH_DESKTOP_WINDOWS_SIGNTOOL = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
        Sort-Object { [version]($_.Directory.Parent.Name) } -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $env:DSH_DESKTOP_WINDOWS_SIGNTOOL) { throw 'signtool.exe not found: install the Windows SDK signing tools' }

$buildRoot = [IO.Path]::GetFullPath($BuildRoot)
$jobRoot = Join-Path $buildRoot $env:CI_JOB_ID
$upstream = Join-Path $jobRoot 'dsh'
$outputNorm = $Output.TrimEnd('\', '/')
$jobNorm = $jobRoot.TrimEnd('\', '/')
if ($outputNorm.Equals($jobNorm, [StringComparison]::OrdinalIgnoreCase) -or $outputNorm.StartsWith("$jobNorm$([IO.Path]::DirectorySeparatorChar)", [StringComparison]::OrdinalIgnoreCase)) { throw 'Package output must be outside the temporary build directory' }
$archive = Join-Path ([IO.Path]::GetFullPath($ArchiveRoot)) $buildVersion
# 归档的判断、恢复、写入都在 tools/build/release-archive.mjs（与 build-desktop-release.sh 共用，审计 1215 R6）。
# 写入的最后一步才写 win-x64.done；有它才算已归档。安装包缺 .sha256 或 .sha512 的归档不恢复。
$archiveTool = Join-Path $root 'tools/build/release-archive.mjs'
$archiveArgs = @('--archive', $archive, '--target', 'win-x64', '--prefix', "$artifact-$buildVersion-win-x64.exe", '--version', $buildVersion, '--output', $Output, '--sha512')
$archiveStatus = & node $archiveTool status @archiveArgs
if ($LASTEXITCODE -ne 0) { throw "Could not read the release archive at $archive" }
if ($archiveStatus -eq 'incomplete') {
    # 上次作业写归档写到一半被杀，或是改用 .done 标记之前的旧归档（方案 Q3：不重建、不上传，人工核对后补 win-x64.done 或删掉重建）。
    throw "Release $buildVersion has files at $archive but no win-x64.done: check them by hand, then add win-x64.done or remove them to rebuild; not rebuilding or uploading"
}
if ($archiveStatus -eq 'done') {
    # 标签和 nightly 的版本号在重试时不变：上次已签名归档、只是上传失败，重试就从归档恢复 publish/、evidence/
    # 和 version.txt，交给下一步 upload-release.ps1 补传，不重新构建（与 build-desktop-release.sh 相同）。
    if (-not ($env:CI_COMMIT_TAG -or $nightly)) { throw "Release $buildVersion is already archived at $archive; remove it first to rebuild" }
    & node $archiveTool restore @archiveArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Restoring release $buildVersion from $archive failed; not uploading" }
    return
}
if ($archiveStatus -ne 'absent') { throw "Unexpected release archive status: $archiveStatus" }
New-Item -ItemType Directory -Force $jobRoot | Out-Null
try {
    # 先核对槽里的证书并导出公钥证书：官方流程按它的指纹校验每个签名。
    $certificate = Join-Path $jobRoot 'signer.cer'
    & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'codesign.ps1') -ExportCertificate $certificate
    $env:DSH_DESKTOP_WINDOWS_CER_FILE = $certificate
    $thumbprint = [Security.Cryptography.X509Certificates.X509Certificate2]::new($certificate).Thumbprint

    # Node/pnpm 与运行时、媒体缓存都不用 .local/ 或用户目录里未受保护作业也能写的共用目录：工具链放在本作业目录，
    # 包缓存放在只有受保护作业使用的 BuildRoot 下（D:/tokenworks-builds；签名机只跑受保护的作业，合并请求的代码不在这台机器上执行）。
    $env:DSH_DESKTOP_PACKAGE_CACHE_DIR = Join-Path $buildRoot 'release-cache/runtime'
    $env:TOKENWORKS_MEDIA_CACHE = Join-Path $buildRoot 'release-cache/media'
    if (-not $env:TOKENWORKS_BUILD_ROOT) { $env:TOKENWORKS_BUILD_ROOT = $buildRoot }
    & pwsh -NoProfile -File "$root/tools/Build-Desktop.ps1" -UpstreamRoot $upstream -BuildVersion $buildVersion -Release -ToolRoot (Join-Path $jobRoot 'toolchain')
    $build = Get-Content "$root/.local/desktop-build.json" -Raw | ConvertFrom-Json
    $artifacts = Join-Path $build.upstream 'apps/desktop/.desktop-build/targets/win-x64/artifacts'
    $installer = Join-Path $artifacts "$artifact-$buildVersion-win-x64.exe"
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $thumbprint -or -not $signature.TimeStamperCertificate) {
        throw "Installer signature is not the school certificate with a timestamp: $($signature.Status)"
    }
    # 客户端更新时用同一段代码核对发布者（edition/publisher/desktop-updates.json 的 windowsPublisher）：这里通不过，已发布的客户端就不会安装这个包。
    & node "$root/tools/release/check-installer-publisher.mjs" $installer
    if ($LASTEXITCODE -ne 0) { throw 'Installer does not pass the client publisher check (windowsPublisher in edition/publisher/desktop-updates.json)' }
    # The Runner keeps .local between jobs. Without clearing, earlier rehearsal and release installers stay in publish/
    # and are archived and uploaded with this one (0.2.201 and 0.2.202 both carried stale packages to the cloud folder).
    foreach ($stale in "$Output/publish", "$Output/evidence") {
        if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Recurse -Force }
    }
    New-Item -ItemType Directory -Force "$Output/publish", "$Output/evidence" | Out-Null
    Copy-Item -LiteralPath $installer -Destination "$Output/publish"
    $blockmap = "$installer.blockmap"
    if (Test-Path -LiteralPath $blockmap) { Copy-Item -LiteralPath $blockmap -Destination "$Output/publish" }
    Copy-Item "$($build.source)/source-receipt.json", "$($build.source)/desktop.lock.json" "$Output/evidence"
    # Writes .sha256 and the base64 .sha512 (differential download, 0.2.204 on: the release script signs it into the update
    # manifest), refuses files in publish/ that are not this build, writes version.txt, archives publish/ and evidence/,
    # and writes win-x64.done last.
    & node $archiveTool write @archiveArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Archiving signed release $buildVersion failed" }
} finally {
    & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'remove-build-tree.ps1') -Path $jobRoot -BuildRoot $buildRoot
}
