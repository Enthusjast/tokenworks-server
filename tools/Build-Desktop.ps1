#Requires -Version 5.1
# -Release：签名正式版（需 TOKENWORKS_RELEASE=1、TOKENWORKS_IDENTITY=release 与签名设置，见 ci/build-desktop-release.ps1）；缺省为不签名测试包。
# -ToolRoot：Node 与 pnpm 的存放目录，缺省 .local/toolchain。正式版由 ci/build-desktop-release.ps1 指到本作业的临时目录，
# 不用 Runner 上各作业共用、未受保护作业也能写的 .local/。
# -OfficialBuildCache：合并请求检查专用（只配 -DevelopmentOnly）。官方源码固定放在 <缓存>/dsh，官方编译通过后记下一个键
# （desktop.lock.json、学校补丁、下面的 $officialBuildCacheVersion、Node 与 pnpm 版本）；下一次作业键相同、且已跟踪文件只有补丁改过的那些，就直接用这份已编译的
# 源码，跳过克隆、官方完整编译和删除整棵树。路径固定是因为 pnpm 在 Windows 上的目录联接记的是绝对路径，搬走就失效。
# 出包的作业从不设它。另一个作业占着缓存时（锁文件），本次退回 -UpstreamRoot 原来的位置从头编译。
param([string]$UpstreamRoot, [switch]$DevelopmentOnly, [string]$BuildVersion, [switch]$Release, [string]$ToolRoot, [string]$OfficialBuildCache)
$ErrorActionPreference = 'Stop'
$editionRoot = Split-Path $PSScriptRoot -Parent
$checkout = $editionRoot
$lock = Get-Content -LiteralPath (Join-Path $editionRoot 'desktop.lock.json') -Raw | ConvertFrom-Json
if (-not $UpstreamRoot) { $UpstreamRoot = Join-Path $editionRoot '.local/dsh' }
$UpstreamRoot = [IO.Path]::GetFullPath($UpstreamRoot)
$toolRoot = if ($ToolRoot) { [IO.Path]::GetFullPath($ToolRoot) } else { Join-Path $editionRoot '.local/toolchain' }
function Get-Sha256Hex([IO.Stream]$Stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Stream)) -replace '-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}
# The archive hash is pinned in desktop.lock.json; node.exe is compared with its entry in that verified archive on
# every use, so a node.exe swapped in the shared cache by an earlier (possibly unprotected) job is never run.
function Use-PinnedNode {
    $nodeFolder = "node-v$($lock.node)-win-x64"
    $nodeDirectory = Join-Path $toolRoot $nodeFolder
    $archive = Join-Path $toolRoot "$nodeFolder.zip"
    New-Item -ItemType Directory -Force -Path $toolRoot | Out-Null
    if (-not (Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $lock.nodeWindowsSHA256) {
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v$($lock.node)/$nodeFolder.zip" -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $lock.nodeWindowsSHA256) { throw 'Node archive SHA-256 mismatch' }
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entry = $zip.GetEntry("$nodeFolder/node.exe")
        if (-not $entry) { throw 'Pinned Node archive has no node.exe' }
        $stream = $entry.Open()
        try { $expected = Get-Sha256Hex $stream } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
    $nodeExe = Join-Path $nodeDirectory 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeExe) -or (Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) {
        if (Test-Path -LiteralPath $nodeDirectory) { Remove-Item -LiteralPath $nodeDirectory -Recurse -Force }
        Expand-Archive -LiteralPath $archive -DestinationPath $toolRoot
        if ((Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'node.exe does not match the pinned Node archive' }
    }
    $env:PATH = "$nodeDirectory;$env:PATH"
}
# Release builds never take node or pnpm from PATH. Other builds don't either, unless a developer sets
# TOKENWORKS_ALLOW_PATH_TOOLCHAIN=1 on their own machine (never in CI) and the versions match the lock.
$allowPathToolchain = -not $Release -and $env:TOKENWORKS_ALLOW_PATH_TOOLCHAIN -eq '1' -and -not $env:CI
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $allowPathToolchain -or -not $nodeCommand -or ((& $nodeCommand.Source --version) -ne "v$($lock.node)")) { Use-PinnedNode }
$pnpmCommand = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
if (-not $allowPathToolchain -or -not $pnpmCommand -or ((& $pnpmCommand.Source --version) -ne $lock.pnpm)) {
    # Reinstalled into the tool directory every time (release builds always: $allowPathToolchain is false for -Release),
    # integrity pinned to the lock (tools/build/pinned-toolchain.mjs, run by the pinned Node above).
    $pnpmBin = & node (Join-Path $PSScriptRoot 'build/pinned-toolchain.mjs') pnpm --prefix $toolRoot --fresh
    if ($LASTEXITCODE -ne 0) { throw 'Pinned pnpm installation failed' }
    $env:PATH = "$pnpmBin;$env:PATH"
}
if (Test-Path -LiteralPath (Join-Path $checkout '.git')) {
    # Each build leaves .local/src-* (packaging) or .local/campus-* (-DevelopmentOnly) — about 3 GB each.
    # .local/ is excluded from git clean, so remove the snapshots earlier builds left; one checkout runs one job at a time.
    # rd removes directory junctions without entering them (see ci/remove-build-tree.ps1).
    $localRoot = Join-Path $checkout '.local'
    if ((Test-Path -LiteralPath $localRoot) -and -not ((Get-Item -LiteralPath $localRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        foreach ($pattern in 'src-*', 'campus-*') {
            foreach ($stale in Get-ChildItem -LiteralPath $localRoot -Directory -Filter $pattern) {
                & cmd.exe /d /c rd /s /q "\\?\$($stale.FullName)"
                if ((Test-Path -LiteralPath $stale.FullName) -and -not ($stale.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    Remove-Item -LiteralPath $stale.FullName -Recurse -Force
                }
            }
        }
    }
    if (-not $DevelopmentOnly) {
        $editionRoot = & node (Join-Path $PSScriptRoot 'build/export-desktop-source.mjs') $checkout
        if ($LASTEXITCODE -ne 0) { throw 'Edition source export failed' }
    }
}
$auditArgs = @('--root', $editionRoot, '--edition', 'tokenworks')
if (-not $DevelopmentOnly) { $auditArgs += '--verify-receipt' }
& node (Join-Path $editionRoot 'tools/upstream/audit-eduwork-distribution.mjs') @auditArgs
if ($LASTEXITCODE -ne 0) { throw 'Source audit failed; packaging requires a matching edition receipt' }
& node (Join-Path $editionRoot 'tools/upstream/check-sources.mjs') $editionRoot
if ($LASTEXITCODE -ne 0) { throw 'Source registrations are incomplete' }
$patch = Join-Path $editionRoot 'edition/desktop/deepseek.patch'
# 官方编译缓存的版本号，进缓存键。改了从克隆官方源码到「pnpm run build」之间任何会影响编译结果的步骤（克隆与检出、打学校补丁、
# pnpm install、官方编译的参数或环境变量）时把它加一，让各机器上旧的缓存失效；只改本脚本其他地方不用动它。
# 以前键里放的是整个脚本的哈希，脚本任何一处改动都会让缓存失效，几个都改了脚本的合并请求轮流跑时互相删缓存（12-15）。
$officialBuildCacheVersion = 2
$officialBuildKey = $null
$officialBuildReused = $false
$officialBuildMarker = $null
if ($OfficialBuildCache) {
    if (-not $DevelopmentOnly -or $Release) { throw '-OfficialBuildCache is for -DevelopmentOnly checks only' }
    $officialCacheRoot = [IO.Path]::GetFullPath($OfficialBuildCache)
    New-Item -ItemType Directory -Force $officialCacheRoot | Out-Null
    # Held until this process ends; ci/prune-runner-disk.ps1 takes the same lock before it removes the cached tree.
    $officialBuildLock = $null
    try { $officialBuildLock = [IO.File]::Open((Join-Path $officialCacheRoot 'dsh.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { Write-Warning "The official build cache is in use by another job; building in $UpstreamRoot instead" }
    if ($officialBuildLock) {
        $UpstreamRoot = Join-Path $officialCacheRoot 'dsh'
        $keyParts = @(
            "lock=$((Get-FileHash -LiteralPath (Join-Path $editionRoot 'desktop.lock.json') -Algorithm SHA256).Hash)",
            "patch=$((Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash)",
            "version=$officialBuildCacheVersion",
            "node=$(& node --version)", "pnpm=$(& pnpm.cmd --version)", "os=$([Environment]::OSVersion.Platform)"
        )
        $officialBuildKey = Get-Sha256Hex ([IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($keyParts -join "`n")))
        $officialBuildMarker = Join-Path $UpstreamRoot '.git/tokenworks-official-build'
        if (Test-Path -LiteralPath $UpstreamRoot) {
            # Say why a tree is not reused: 12-15 job 48809 rebuilt with an unexplained "does not match".
            $why = if (-not (Test-Path -LiteralPath $officialBuildMarker)) { 'no passed-build marker' }
                elseif ((Get-Content -LiteralPath $officialBuildMarker -Raw).Trim() -ne $officialBuildKey) { 'marker holds another key' }
                elseif ((& git -C $UpstreamRoot rev-parse HEAD) -ne $lock.commit) { 'HEAD is not the locked commit' }
                else { $null }
            $reusable = -not $why
            if ($reusable) {
                # Informational only. The official build rewrites some tracked files on Windows (job 48809 refused a tree
                # that had just passed), so tracked files outside the patch no longer block reuse; the patch itself is
                # still checked below (reverse apply), and this cache is trusted like the campus package cache.
                $patched = @(& git -C $UpstreamRoot apply --numstat $patch | ForEach-Object { ($_ -split "`t", 3)[2] })
                $extra = @(& git -C $UpstreamRoot diff --name-only HEAD | Where-Object { $_ -notin $patched })
                if ($extra.Count) { Write-Host "Official build cache: $($extra.Count) tracked file(s) outside the school patch differ from the locked commit, e.g. $(($extra | Select-Object -First 3) -join ', ')" }
            }
            if ($reusable) {
                $officialBuildReused = $true
            } else {
                Write-Host "Official build cache not reused ($why) for $($officialBuildKey.Substring(0, 12)); removing it and building again"
                & cmd.exe /d /c rd /s /q "\\?\$UpstreamRoot"
                if (Test-Path -LiteralPath $UpstreamRoot) { Remove-Item -LiteralPath $UpstreamRoot -Recurse -Force }
            }
        }
        $env:TOKENWORKS_OFFICIAL_BUILD_KEY = $officialBuildKey
        $env:TOKENWORKS_PROBE_CACHE = Join-Path $officialCacheRoot 'probes'
    }
}
if (-not (Test-Path -LiteralPath $UpstreamRoot)) {
    # The locked official commit is cloned from a mirror on this machine (<build root>/.cache/upstream), filled from GitHub
    # only when it lacks the commit, with retries over HTTP/1.1: the signing machine's direct clones from GitHub kept being
    # reset at night (nightly jobs 47331, 47472, 47800). The commit id is checked below, so the mirror cannot change the
    # source. TOKENWORKS_UPSTREAM_MIRROR overrides its location; without a build root the old direct clone is used.
    $mirrorBase = if ($env:TOKENWORKS_BUILD_ROOT) { Join-Path $env:TOKENWORKS_BUILD_ROOT '.cache/upstream' } else { $null }
    $mirror = if ($env:TOKENWORKS_UPSTREAM_MIRROR) { $env:TOKENWORKS_UPSTREAM_MIRROR } elseif ($mirrorBase) { Join-Path $mirrorBase 'deepseek-harness.git' } else { $null }
    # tools/build/upstream-checkout.mjs (all builds, release included): fetch only when the mirror's pinned branch does
    # not hold the locked commit, HTTP/1.1 with 4 attempts, clone of that branch only, commit id checked after checkout.
    $checkoutArgs = if ($mirror) { @('--mirror', $mirror) } else { @('--direct') }
    & node (Join-Path $PSScriptRoot 'build/upstream-checkout.mjs') --dest $UpstreamRoot @checkoutArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Pinned source checkout failed' }
}
if ((& git -C $UpstreamRoot rev-parse HEAD) -ne $lock.commit) { throw 'Official checkout does not match desktop.lock.json; existing files were retained' }
# 合并请求按文本合并补丁：核对它仍能应用到锁定提交，并且与重新生成的结果逐字节相同（tools/build/desktop-patch.mjs，与 Build-Desktop.sh 相同）。
# 只读官方检出的对象库。正式版从已经这样核对过的 dev 构建，不在发版当口再加一道可能误报的检查。
if (-not $Release) {
    & node (Join-Path $editionRoot 'tools/build/desktop-patch.mjs') verify --root $editionRoot --upstream $UpstreamRoot
    if ($LASTEXITCODE -ne 0) { throw 'School patch does not match its regenerated form; see tools/build/desktop-patch.mjs' }
}
if ($Release) {
    # Release builds start from the exact locked tree: drop uncommitted and untracked files (including ignored build output)
    # that an earlier job may have left, then apply the school patch below.
    & git -C $UpstreamRoot reset --hard $lock.commit
    if ($LASTEXITCODE -ne 0) { throw 'Official checkout reset failed' }
    & git -C $UpstreamRoot clean -ffdx
    if ($LASTEXITCODE -ne 0) { throw 'Official checkout clean failed' }
}
# A clean checkout is expected to fail the reverse check. Windows PowerShell
# treats native stderr as an error under Stop, before LASTEXITCODE can be read.
$ErrorActionPreference = 'Continue'
try { & git -C $UpstreamRoot apply --reverse --check $patch 2>$null }
finally { $ErrorActionPreference = 'Stop' }
if ($LASTEXITCODE -ne 0) {
    & git -C $UpstreamRoot apply --check $patch
    if ($LASTEXITCODE -ne 0) { throw 'School patch conflicts with the checkout; existing changes were retained' }
    & git -C $UpstreamRoot apply $patch
    if ($LASTEXITCODE -ne 0) { throw 'School patch failed' }
}
Push-Location $editionRoot
try {
    & pnpm.cmd --dir $UpstreamRoot install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Official frozen dependency installation failed' }
    & node tools/build/prepare-desktop-dev.mjs $UpstreamRoot
    if ($LASTEXITCODE -ne 0) { throw 'Campus build dependency preparation failed' }
    # 自动电脑操作助手的学校名称（edition/desktop/cua-rebrand.json），只改名字这类元数据。
    & node tools/build/cua-rebrand.mjs apply $UpstreamRoot
    if ($LASTEXITCODE -ne 0) { throw 'Computer Use helper rename failed' }
    $campus = Join-Path $editionRoot ('.local/campus-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
    $env:TOKENWORKS_CAMPUS_DIR = $campus
    $env:TOKENWORKS_EDITION_ROOT = $editionRoot
    $env:DSH_GATE_CONCURRENCY = '2'
    $env:DSH_GATE_FAIL_FAST = '1'
    if ($DevelopmentOnly) {
        # Respect DSH_GATE_CONCURRENCY (2) instead of forcing --serial, matching packaging builds.
        if ($officialBuildReused) {
            Write-Host "Official build unchanged ($($officialBuildKey.Substring(0, 12))): reusing the tree that passed on this machine"
        } else {
            & pnpm.cmd --dir $UpstreamRoot run build
            if ($LASTEXITCODE -ne 0) { throw 'Official full build failed' }
        }
        # Also extracts the pinned Electron that Check-Campus runs its updater probes in; the npm package has no binary.
        & pnpm.cmd --dir (Join-Path $UpstreamRoot 'apps/desktop') run prepare:runtime
        if ($LASTEXITCODE -ne 0) { throw 'Official Electron and Python runtime preparation failed' }
        # The official build passed for this key; a later school step failing does not make the tree unusable.
        if ($officialBuildMarker -and -not $officialBuildReused) { [IO.File]::WriteAllText($officialBuildMarker, "$officialBuildKey`n") }
        $env:DSH_OFFICE_PYTHON = Join-Path $UpstreamRoot 'apps/desktop/.desktop-build/targets/win-x64/runtime/primary-runtime/dependencies/python/python.exe'
        & node tools/build/build-campus.mjs $campus
        if ($LASTEXITCODE -ne 0) {
            # run-isolated-builds.mjs captures each package's npm output in <campus>/.build/*.log and only
            # prints a log once its step settles. When the build-campus node process itself dies mid-step
            # (job 48396: killed without any output), the job log would show nothing but this failure. Dump
            # whatever landed on disk before failing: missing or empty files are skipped, and any error in
            # this diagnostic must not mask the original failure or change the exit behaviour.
            try {
                Get-ChildItem -LiteralPath (Join-Path $campus '.build') -Filter '*.log' -ErrorAction SilentlyContinue |
                    Where-Object Length -gt 0 |
                    ForEach-Object { Write-Host "===== $($_.Name) ====="; Get-Content -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
            } catch { }
            throw 'Campus plugin build failed'
        }
        & pnpm.cmd --dir $UpstreamRoot run build:desktop
    } else {
        if ($Release -and ($env:TOKENWORKS_RELEASE -ne '1' -or $env:TOKENWORKS_IDENTITY -notin @('release', 'nightly'))) { throw 'Signed builds need TOKENWORKS_RELEASE=1 and TOKENWORKS_IDENTITY=release or nightly' }
        if (-not $Release -and $env:TOKENWORKS_RELEASE -eq '1') { throw 'TOKENWORKS_RELEASE=1 requires -Release' }
        $packageArgs = @('run', $(if ($Release) { 'package:win:x64' } else { 'package:win:x64:unsigned' }))
        if ($BuildVersion) { $packageArgs += @('--build-version', $BuildVersion) }
        & pnpm.cmd --dir (Join-Path $UpstreamRoot 'apps/desktop') @packageArgs
    }
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed' }
    # Packaging built only the artifacts; the official type check of tests and scripts runs beside the school checks.
    $checkLog = Join-Path $campus 'build-check.log'
    $check = if (-not $DevelopmentOnly) {
        Start-Process -FilePath (Get-Command pnpm.cmd).Source -ArgumentList @('--dir', "`"$UpstreamRoot`"", 'run', 'build:check') -NoNewWindow -PassThru `
            -RedirectStandardOutput $checkLog -RedirectStandardError "$checkLog.err"
    }
    # Reading Handle keeps the exit code available after the process ends.
    if ($check) { $null = $check.Handle }
    try {
        & (Join-Path $editionRoot 'tools/Check-Campus.ps1') -UpstreamRoot $UpstreamRoot -CampusRoot $campus
        if ($LASTEXITCODE -ne 0) { throw 'Campus checks failed' }
        if (-not $DevelopmentOnly) {
            & node tools/probes/smoke-campus-runtime.mjs (Join-Path $UpstreamRoot "apps/desktop/.desktop-build/targets/win-x64/$(if ($Release) { 'artifacts' } else { 'unsigned-artifacts' })/win-unpacked")
            if ($LASTEXITCODE -ne 0) { throw 'Packaged school profile failed to start' }
        }
    } catch {
        # A failed school check leaves the type check running; stop its whole tree so the build folder can be removed.
        if ($check -and -not $check.HasExited) { & taskkill.exe /T /F /PID $check.Id | Out-Null }
        throw
    }
    if ($check) {
        $check.WaitForExit()
        Get-Content -LiteralPath $checkLog, "$checkLog.err" -ErrorAction SilentlyContinue | Write-Host
        if ($check.ExitCode -ne 0) { throw 'Official build:check failed' }
    }
    New-Item -ItemType Directory -Force (Join-Path $checkout '.local') | Out-Null
    [IO.File]::WriteAllText((Join-Path $checkout '.local/desktop-build.json'), (@{upstream=$UpstreamRoot;campus=$campus;source=$editionRoot;node=(Get-Command node).Source;pnpm=(Get-Command pnpm.cmd).Source} | ConvertTo-Json) + "`n", [Text.UTF8Encoding]::new($false))
} finally { Pop-Location }
