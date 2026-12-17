import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { auditDistribution } from '../upstream/audit-eduwork-distribution.mjs'

const ROOT = new URL('../../', import.meta.url)
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8')

test('TW-29: auditDistribution rejects .p8/.key files, encrypted private keys, and secrets inside .sh scripts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-audit-keys-'))
  try {
    writeFileSync(join(dir, 'apple.p8'), 'placeholder\n')
    writeFileSync(join(dir, 'tls.key'), 'placeholder\n')
    const fakeHeader = ['-----BEGIN', 'ENCRYPTED PRIVATE', 'KEY-----'].join(' ')
    const fakePgp = ['-----BEGIN', 'PGP PRIVATE KEY', 'BLOCK-----'].join(' ')
    writeFileSync(join(dir, 'leak.sh'), `echo "${fakeHeader}"\n`)
    writeFileSync(join(dir, 'pgp.conf'), `${fakePgp}\n`)
    const report = auditDistribution({ root: dir, edition: 'generic' })
    assert.ok(report.errors.some(e => e.startsWith('apple.p8:')), 'must reject .p8 extension')
    assert.ok(report.errors.some(e => e.startsWith('tls.key:')), 'must reject .key extension')
    assert.ok(report.errors.some(e => e.startsWith('leak.sh: private key')), 'must scan .sh for ENCRYPTED PRIVATE KEY')
    assert.ok(report.errors.some(e => e.startsWith('pgp.conf: private key')), 'must scan .conf for PGP PRIVATE KEY BLOCK')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('TW-28 / TW-66 / TW-68 / TW-25: CI and deploy shell scripts enforce strict verification and rollback', () => {
  const setupLinux = read('ci/setup-linux-check-runner.sh')
  assert.doesNotMatch(setupLinux, /\[\s+-n\s+"\$want"\s+\]\s+&&/)
  assert.match(setupLinux, /\[\s+-n\s+"\$want"\s+\]\s+\|\|\s+\{/)

  const releaseDesktop = read('ci/release-desktop.sh')
  assert.doesNotMatch(releaseDesktop, /<\s*<\(links_for\b/)

  const createRelease = read('ci/create-release.sh')
  assert.match(createRelease, /\(\(\s*\$#\s*>\s*0\s*\)\)/)

  const syncUpdates = read('deploy/sync-updates.sh')
  assert.match(syncUpdates, /!\s+-name\s+'nightly-\*\.yml'/)
  assert.match(syncUpdates, /if ! docker exec nginx nginx -s reload; then[\s\S]*?restore_map/)
})

test('TW-67 / TW-70 / TW-71 / TW-73 / TW-93: build, staging, smoke, and site scripts hardened', () => {
  const stageNightly = read('ci/stage-nightly-update.mjs')
  assert.match(stageNightly, /stage\(platform,\s*'-',\s*file,\s*String\(bytes\),\s*sidecar,\s*link,\s*`sha512=\$\{sha512\}`\)/)

  // 打包入口和开发用配置的插件行都在随包插件清单里（edition/distribution.json 的 plugins，R3）。
  const bundled = JSON.parse(read('edition/distribution.json')).plugins.map(row => row.id)
  for (const id of [
    'activity-insights',
    'component-inventory',
    'component-inventory-ui',
    'eduwork-artifact-publish',
    'memories',
  ]) {
    assert.ok(bundled.includes(id), `bundled plugin list missing ${id}`)
  }

  const smoke = read('tools/probes/smoke-appimage-launch.mjs')
  assert.match(smoke, /SIGKILL/)
  assert.match(smoke, /\{ref:false\}/)
  assert.match(smoke, /match\(\/\^\(\\d\{1,5\}\)/)

  const prep = read('tools/build/prepare-studio-resources.mjs')
  assert.match(prep, /rename\(temp,\s*archive\)/)
  assert.match(prep, /mkdtemp\(join\(tmpdir\(\),\s*'tokenworks-whisper-'\)\)/)
  // whisper-cli 只在合并请求检查（TOKENWORKS_CAMPUS_BUILD_CACHE）时复用，键含源码、编译参数和编译器版本；存入时整体改名（12-16）。
  assert.match(prep, /process\.env\.TOKENWORKS_CAMPUS_BUILD_CACHE\n\s*\? join\(resolve\(process\.env\.TOKENWORKS_CAMPUS_BUILD_CACHE\), 'whisper', transcriptionBuildKey\(engine\.linuxSource\.sha256, options\)\)/)
  assert.match(prep, /execFileSync\('cmake', \['-S', source, '-B', buildDir, \.\.\.options\]/)
  assert.match(prep, /cmake: toolVersion\('cmake'\), cc: toolVersion\(process\.env\.CC \|\| 'cc'\), cxx: toolVersion\(process\.env\.CXX \|\| 'c\+\+'\)/)
  assert.match(prep, /await rename\(staging, target\)/)
  for (const script of ['ci/build-desktop-release.sh', 'ci/build-desktop-release.ps1', 'ci/build-official-test.ps1']) assert.match(read(script), /TOKENWORKS_CAMPUS_BUILD_CACHE/, script)

  const site = read('site/tokenworks/index.html')
  assert.doesNotMatch(site, /timers\.push\(setTimeout/)
  // 新版亮点只放写在页面里的最近三个版本，不再从更新说明页分批加载旧版本（TW-93 的分页加载随之去掉）
  assert.doesNotMatch(site, /fetch\('releases\//)
  assert.equal((site.match(/<article class="card/g) || []).length, 3)

  const importLegacy = read('tools/migration/import-legacy-data.mjs')
  assert.match(importLegacy, /fromSource === '\.\.' \|\| fromSource\.startsWith\(`\.\.\$\{sep\}`\)/)

  const panLink = read('tools/release/pan-link.mjs')
  assert.match(panLink, /spawnSync\('security',\s*\['-i'\]/)
  assert.match(panLink, /-X \$\{hex\}/)

  const codesign = read('ci/codesign.ps1')
  assert.match(codesign, /\$files = @\(foreach/)
  assert.match(codesign, /& \$signtool verify \/pa \/q @chunk/)

  const signMac = read('tools/build/sign-campus-macos.mjs')
  assert.match(signMac, /codesignWithRetry/)

  const winRunner = read('ci/setup-windows-runner.ps1')
  const setupLinuxForGo = read('ci/setup-linux-check-runner.sh')
  assert.match(winRunner, /Assert-Sha256/)
  assert.match(winRunner, /Assert-Authenticode/)
  assert.match(winRunner, /\$content -is \[byte\[\]\]/)
  assert.match(winRunner, /downloads\.rclone\.org\/version\.txt/)
  assert.match(winRunner, /\$gitProc\.ExitCode -ne 0/)
  // 审计 2026-12-12 S-4：本地放的 Node 包没有 .sha256 时也要校验（取官方校验和），不能因为是本地文件就跳过。
  assert.doesNotMatch(winRunner, /\$nodeFromLocal/, 'no checksum skip for a locally placed Node archive')
  // 12-15 起不再装 Go：check 从 11-22 起不跑旧底座的 Go 测试，官方源码也没有 Go 代码。
  assert.doesNotMatch(winRunner, /\bGoVersion\b|go\.exe|Program Files\\Go/)
  assert.doesNotMatch(setupLinuxForGo, /GO_VERSION|\/go\/bin|GOPROXY/)
  assert.match(winRunner, /if \(-not \$nodeHash\) \{\s*\n\s*\$nodeSums = Download-Text "https:\/\/nodejs\.org\/dist\/v\$NodeVersion\/SHASUMS256\.txt"/)
  assert.match(winRunner, /\n\$?Assert-Sha256 \$nodeZip \$nodeHash \$nodeZipName\n/)
  // .NET 10 SDK：官方 Windows 包用 dotnet publish 编电脑操作辅助程序，没有它测试包打不出来（12-15 作业 48651）。
  // 安装程序要有微软的有效签名，装完核对 SDK 确实在。
  assert.match(winRunner, /Download "https:\/\/aka\.ms\/dotnet\/\$DotnetChannel\/dotnet-sdk-win-x64\.exe" \$dotnetSetup\n\s*Assert-Authenticode \$dotnetSetup/)
  assert.match(winRunner, /\$dotnetSigner -notmatch '\\bO=Microsoft Corporation\\b'/)
  assert.match(winRunner, /\$dotnetProc\.ExitCode -notin 0, 3010/)
  assert.match(winRunner, /\[string\]\$DotnetChannel = '10\.0'/)
  assert.match(winRunner, /Add-MachinePath 'C:\\Program Files\\dotnet'/)
  // Assert-Sha256 本身在没有校验和时报错退出。
  assert.match(winRunner, /if \(-not \$expected -or \$expected -notmatch '\^\[0-9a-fA-F\]\{64\}\$'\) \{ throw "Missing or invalid SHA-256/)
  assert.equal([...Buffer.from(winRunner)].some(b => b > 127), false, 'setup-windows-runner.ps1 must remain strictly ASCII')
})

test('Windows builds clone the locked official commit through a local mirror with retries (nightly GitHub resets, 12-12)', () => {
  const build = read('tools/Build-Desktop.ps1')
  assert.match(build, /'\.cache\/upstream'/)
  // 开发构建和测试包经 tools/build/upstream-checkout.mjs（行为见 build-modules.test.mjs），镜像位置仍由本脚本给出。
  assert.match(build, /\$checkoutArgs = if \(\$mirror\) \{ @\('--mirror', \$mirror\) \} else \{ @\('--direct'\) \}/)
  assert.match(build, /build\/upstream-checkout\.mjs'\) --dest \$UpstreamRoot @checkoutArgs/)
  assert.match(build, /build\/pinned-toolchain\.mjs'\) pnpm --prefix \$toolRoot --fresh/)
  // R6 第 ③ 步起正式版（-Release）也走这两个模块：脚本里不再有自己的 fetch、重试和 npm 安装（审计 1215 R6）。
  assert.doesNotMatch(build, /http\.version=HTTP\/1\.1|\bnpm(\.cmd)? install|Invoke-PinnedFetch/)
  assert.doesNotMatch(build, /if \(-not \$Release\) \{\s*\n\s*# tools\/build\/upstream-checkout/)
  // 正式版从不用 PATH 上的 node / pnpm，所以总是走上面那次 --fresh 安装。
  assert.match(build, /\$allowPathToolchain = -not \$Release -and /)
  // The commit id is still checked again after the module's own check.
  assert.match(build, /if \(\(& git -C \$UpstreamRoot rev-parse HEAD\) -ne \$lock\.commit\) \{ throw/)
  // -DevelopmentOnly respects DSH_GATE_CONCURRENCY instead of forcing --serial.
  assert.doesNotMatch(build, /run build --serial/)
  assert.match(build, /& pnpm\.cmd --dir \$UpstreamRoot run build\r?\n/)
  assert.match(read('ci/build-official-test.ps1'), /if \(-not \$env:TOKENWORKS_BUILD_ROOT\) \{ \$env:TOKENWORKS_BUILD_ROOT = \$buildRoot \}/)
  assert.match(read('ci/build-desktop-release.ps1'), /if \(-not \$env:TOKENWORKS_BUILD_ROOT\) \{ \$env:TOKENWORKS_BUILD_ROOT = \$buildRoot \}/)
})

test('Linux and macOS build scripts clone the locked official commit through an isolated local mirror with retries', () => {
  // Linux 测试包经 tools/build/upstream-checkout.mjs（重试、只认固定分支、核对提交号、不删镜像见 build-modules.test.mjs），
  // 这里只核对它给的镜像位置（未受保护作业的 build-cache）和 pnpm 走同一个模块。
  const testBuild = read('ci/build-official-test.sh')
  assert.match(testBuild, /mirror="\$\{TOKENWORKS_UPSTREAM_MIRROR:-\$HOME\/tokenworks-build-cache\/upstream\/deepseek-harness\.git\}"/)
  assert.match(testBuild, /node tools\/build\/upstream-checkout\.mjs --dest "\$upstream" --mirror "\$mirror"/)
  assert.match(testBuild, /node tools\/build\/pinned-toolchain\.mjs pnpm --prefix "\$toolchain" --fresh/)
  assert.doesNotMatch(testBuild, /rm -rf "\$mirror"/)
  // 锁定 Node 经 tools/build/pinned-node.sh 准备（核对、复用、重新下载见 pinned-node.test.mjs）；就位之前不执行 PATH 上的 node。
  const useNode = testBuild.indexOf('use_pinned_node "$toolchain" "$toolchain"\n')
  assert.ok(useNode > testBuild.indexOf('source tools/build/pinned-node.sh\n'))
  assert.doesNotMatch(testBuild.slice(0, useNode), /\bnode (-p|-e|--|tools)/)
  // 正式版脚本（R6 第 ③ 步起）同样经模块检出，镜像在只给正式版作业的 release-cache；归档分支的行为见 release-build-scripts.test.mjs。
  const release = read('ci/build-desktop-release.sh')
  assert.match(release, /mirror="\$\{TOKENWORKS_UPSTREAM_MIRROR:-\$release_cache\/upstream\/deepseek-harness\.git\}"/)
  assert.match(release, /\nrelease_cache="\$HOME\/tokenworks-release-cache"\n/)
  assert.match(release, /node tools\/build\/upstream-checkout\.mjs --dest "\$upstream" "\$\{checkout_args\[@\]\}"/)
  assert.doesNotMatch(release, /rm -rf "\$mirror"|http\.version=HTTP\/1\.1|git clone/)
  // 锁定 Node 就位之前不执行 PATH 上的 node（与测试包相同）。
  const releaseNode = release.indexOf('use_pinned_node "$job_tools" "$release_cache" "$HOME/tokenworks-toolchain"\n')
  assert.ok(releaseNode > release.indexOf('source tools/build/pinned-node.sh\n'))
  assert.doesNotMatch(release.slice(0, releaseNode), /\bnode (-p|-e|--|tools)/)
  if (process.platform !== 'win32') {
    for (const rel of ['ci/build-official-test.sh', 'ci/build-desktop-release.sh', 'tools/build/pinned-node.sh']) {
      const check = spawnSync('bash', ['-n', fileURLToPath(new URL(rel, ROOT))], { encoding: 'utf8' })
      assert.equal(check.status, 0, `${rel} bash syntax check failed:\n${check.stderr}`)
    }
  }
  assert.match(read('ci/build-desktop-release.sh'), /unset TOKENWORKS_CLIENT_ID TOKENWORKS_CAMPUS_BUILD_CACHE/)
  assert.match(read('ci/build-desktop-release.ps1'), /Remove-Item Env:TOKENWORKS_CLIENT_ID, Env:TOKENWORKS_CAMPUS_BUILD_CACHE/)
  assert.match(read('ci/build-official-test.ps1'), /Remove-Item Env:TOKENWORKS_CLIENT_ID, Env:TOKENWORKS_CAMPUS_BUILD_CACHE/)
})

test('Windows test builds prune the Runner disk first and keep release archives and the source mirror (12-12)', () => {
  const prune = read('ci/prune-runner-disk.ps1')
  assert.match(read('ci/build-official-test.ps1'), /prune-runner-disk\.ps1'\) -BuildRoot \$BuildRoot -Checkout \$root/)
  // Only numbered job trees, the two download caches, test archives and ci-<job> folders are touched.
  assert.match(prune, /\$_\.Name -match '\^\\d\+\$'/)
  assert.match(prune, /foreach \(\$cache in 'runtime', 'npm'\)/)
  assert.match(prune, /\$_\.Name -match '-test\\\.\\d\{8\}\\\.\\d\+\\\.\\d\+\$'/)
  assert.match(prune, /\$_\.Name -match '\^ci-\\d\+\$'/)
  assert.match(prune, /\$_\.Name -match '\^\(\?:campus\|src\|update-electron\)-'/)
  assert.doesNotMatch(prune, /upstream'\)/)
  assert.match(prune, /\$tree\.Name -eq \$currentJob/)
  assert.match(prune, /throw "Only \$freeGB GB free/)
  const buildPs1 = read('tools/Build-Desktop.ps1')
  assert.match(buildPs1, /foreach \(\$pattern in 'src-\*', 'campus-\*'\)/)
})

test('macOS and Linux releases install pnpm in the job\'s temporary directory, not the shared .local/ (audit 1215 R6 D7)', () => {
  const script = read('ci/build-desktop-release.sh')
  assert.match(script, /job_tools=\$\(mktemp -d /)
  assert.match(script, /trap 'rm -rf "\$job_tools"' EXIT/)
  assert.match(script, /\ntools="\$job_tools\/pnpm"\n/)
  assert.match(script, /node tools\/build\/pinned-toolchain\.mjs pnpm --prefix "\$tools" --fresh/)
  assert.doesNotMatch(script, /tools="\$PWD\/\.local\//)
})

test('the merge-request official build cache is keyed by an explicit version, not by the whole Build-Desktop.ps1 (12-15)', () => {
  const build = read('tools/Build-Desktop.ps1')
  // A whole-script hash made every edit to Build-Desktop.ps1 drop the cache, and MRs that each edited it deleted each other's cache.
  assert.doesNotMatch(build, /"script=\$\(\(Get-FileHash -LiteralPath \$PSCommandPath/)
  assert.match(build, /\n\$officialBuildCacheVersion = \d+\n/)
  assert.match(build, /"version=\$officialBuildCacheVersion",/)
  // The rule for bumping it sits right above the number.
  assert.match(build, /时把它加一[^\n]*\n[^\n]*\n\$officialBuildCacheVersion = \d+\n/)
  // The rest of the key still covers the locked commit, the school patch and the toolchain.
  assert.match(build, /"lock=\$\(\(Get-FileHash -LiteralPath \(Join-Path \$editionRoot 'desktop\.lock\.json'\)/)
  assert.match(build, /"patch=\$\(\(Get-FileHash -LiteralPath \$patch/)
  assert.match(build, /"node=\$\(& node --version\)", "pnpm=\$\(& pnpm\.cmd --version\)"/)
})
