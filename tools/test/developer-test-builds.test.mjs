import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = new URL('../../', import.meta.url)
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8')

function extractJobBlock(ciYaml, jobName) {
  const lines = ciYaml.split(/\r?\n/)
  const start = lines.findIndex(line => line === `${jobName}:`)
  assert.notEqual(start, -1, `missing job ${jobName} in .gitlab-ci.yml`)
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^[A-Za-z0-9_:.-]+:(?:\s*&[A-Za-z0-9_.-]+)?\s*$/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

test('CI keeps release/signing jobs protected while allowing developer test builds on dev runners', () => {
  const ci = read('.gitlab-ci.yml')

  // Fork MRs must remain blocked at workflow level.
  assert.match(
    ci,
    /\$CI_PIPELINE_SOURCE == "merge_request_event" && \$CI_MERGE_REQUEST_SOURCE_PROJECT_ID == \$CI_PROJECT_ID/,
  )

  // Production / rehearsal / codesign jobs must stay on protected refs and protected runners.
  for (const protectedJob of [
    'release:desktop:windows',
    'release:desktop:macos-arm64',
    'release:desktop:linux',
    'codesign:test:sign',
    'cleanup:review:windows',
    'inspect:official:windows',
  ]) {
    const block = extractJobBlock(ci, protectedJob)
    assert.doesNotMatch(block, /merge_request_event/, `${protectedJob} must never run on merge requests`)
    assert.match(block, /CI_COMMIT_REF_PROTECTED == "true"/, `${protectedJob} must require protected ref`)
  }

  // Developer test package jobs must stay on dev runners without release credentials (#122 / #123 / token-dev protected), support MR manual + branch web runs,
  // upload to the internal Package Registry, and clean up temporary binaries.
  const winJob = extractJobBlock(ci, 'build:official:windows')
  // 受保护 dev 上的包由单独的 :protected 作业在受保护 Runner 上打，标签写死（GitLab 19.6 选 Runner 不认 rules:variables 设的标签变量）；
  // 其余分支和合并请求的作业在受保护 dev 上一律不出现（审计 M4，12-12）。
  const protectedOnlyOnProtectedRunner = (base, protectedName, protectedTags, baseTags) => {
    const baseJob = extractJobBlock(ci, base)
    const protectedJob = extractJobBlock(ci, protectedName)
    assert.match(baseJob, baseTags, base)
    assert.doesNotMatch(baseJob, /TEST_RUNNER/, base)
    assert.match(baseJob, /- if: \$CI_COMMIT_BRANCH == "dev" && \$CI_COMMIT_REF_PROTECTED == "true"\n\s+when: never/, base)
    assert.match(protectedJob, new RegExp(`extends: ${base.replaceAll(':', '\\:')}\\n`), protectedName)
    assert.match(protectedJob, protectedTags, protectedName)
    for (const rule of protectedJob.split('\n    - if: ').slice(1)) {
      if (!/when: never/.test(rule)) assert.match(rule, /\$CI_COMMIT_BRANCH == "dev" && \$CI_COMMIT_REF_PROTECTED == "true"/, protectedName)
    }
  }
  protectedOnlyOnProtectedRunner('build:official:windows', 'build:official:windows:protected', /tags:\s*\[windows,\s*tokenworks,\s*dev-protected\]/, /tags:\s*\[windows,\s*tokenworks,\s*dev\]/)
  protectedOnlyOnProtectedRunner('build:official:linux', 'build:official:linux:protected', /tags:\s*\[linux-dev-protected,\s*tokenworks\]/, /tags:\s*\[linux-dev,\s*tokenworks\]/)
  assert.match(extractJobBlock(ci, 'upload:internal:windows'), /tags:\s*\[windows,\s*tokenworks,\s*dev-protected\]/)
  assert.doesNotMatch(winJob, /codesign/)
  assert.match(winJob, /\$CI_PIPELINE_SOURCE == "merge_request_event" && \$CI_MERGE_REQUEST_TARGET_BRANCH_NAME != \$CI_DEFAULT_BRANCH[\s\S]*?when:\s*manual[\s\S]*?allow_failure:\s*true/)
  assert.match(winJob, /\$BUILD_OFFICIAL_DESKTOP == "1" && \$BUILD_WINDOWS_DEV != "0" && \$CI_PIPELINE_SOURCE == "web" && \$CI_COMMIT_BRANCH/)
  assert.match(winJob, /upload-internal-package\.ps1 -Version \$version -RemoveArchived/)
  assert.match(winJob, /Remove-Item -Path "\$output\/publish\/\*\.exe"/)
  assert.match(winJob, /\.local\/internal-package-link\.md/)

  const linuxJob = extractJobBlock(ci, 'build:official:linux')
  for (const job of ['upload:internal:linux', 'inspect:official:linux']) {
    assert.match(extractJobBlock(ci, job), /tags:\s*\[linux-dev-protected,\s*tokenworks\]/, job)
  }
  assert.doesNotMatch(linuxJob, /tags:\s*\[linux,\s*tokenworks\]/)
  assert.match(linuxJob, /\$CI_PIPELINE_SOURCE == "merge_request_event" && \$CI_MERGE_REQUEST_TARGET_BRANCH_NAME != \$CI_DEFAULT_BRANCH[\s\S]*?when:\s*manual[\s\S]*?allow_failure:\s*true/)
  assert.match(linuxJob, /\$BUILD_OFFICIAL_DESKTOP == "1" && \$BUILD_LINUX_DEV == "1" && \$CI_PIPELINE_SOURCE == "web" && \$CI_COMMIT_BRANCH/)
  assert.match(linuxJob, /upload-internal-package\.ps1 -Version "\$version" -RemoveArchived/)
  assert.match(linuxJob, /rm -f \.local\/test-output\/publish\/\*\.AppImage/)
  assert.match(linuxJob, /\.local\/internal-package-link\.md/)
})

test('MR checks avoid duplicate Windows builds and restrict campus build cache to check jobs only', () => {
  const ci = read('.gitlab-ci.yml')

  const campusCheck = extractJobBlock(ci, 'check:campus')
  assert.match(campusCheck, /\$CI_PIPELINE_SOURCE == "merge_request_event"/)
  assert.doesNotMatch(campusCheck, /when:\s*manual/, 'check:campus must remain automatic on MRs')
  assert.match(campusCheck, /\$env:TOKENWORKS_BUILD_ROOT = \$buildRoot/)
  assert.match(campusCheck, /ci\/prune-runner-disk\.ps1 -BuildRoot \$buildRoot -Checkout \$PWD\.Path -MinFreeGB 15/)
  assert.ok(
    campusCheck.indexOf('ci/prune-runner-disk.ps1') < campusCheck.indexOf('npm ci --prefix tools/build/client-bundles'),
    'check:campus must prune leftover runner dirs before npm ci',
  )
  assert.match(campusCheck, /-Filter 'campus-\*'/)
  assert.match(campusCheck, /\$env:TOKENWORKS_CAMPUS_BUILD_CACHE = Join-Path \$buildRoot '\.cache\/campus-builds'/)

  // 可选的快速校园检查（check:campus:fast）已于 2026-12-15 删除：它的范围完全落在 check:campus 内。
  assert.doesNotMatch(ci, /^check:campus:fast:/m)

  const campusLinux = extractJobBlock(ci, 'check:campus:linux')
  assert.match(campusLinux, /export TOKENWORKS_CAMPUS_BUILD_CACHE="\$HOME\/tokenworks-build-cache\/campus-builds"/)

  // Shipped / packaged builds must never enable TOKENWORKS_CAMPUS_BUILD_CACHE (tools/build/run-isolated-builds.mjs).
  assert.doesNotMatch(read('ci/build-official-test.sh'), /TOKENWORKS_CAMPUS_BUILD_CACHE/)
  for (const packagedJob of [
    'build:official:windows',
    'build:official:windows:protected',
    'build:official:linux',
    'build:official:linux:protected',
    'release:desktop:windows',
    'release:desktop:macos-arm64',
    'release:desktop:linux',
  ]) {
    assert.doesNotMatch(
      extractJobBlock(ci, packagedJob),
      /TOKENWORKS_CAMPUS_BUILD_CACHE/,
      `${packagedJob} must never enable TOKENWORKS_CAMPUS_BUILD_CACHE`,
    )
  }
  assert.match(extractJobBlock(ci, 'build:official:windows'), /\$env:TOKENWORKS_BUILD_ROOT = \$buildRoot/)
})

test('test build and internal package upload scripts enforce unsigned checks, proxy bypass, and output cleanup', () => {
  const uploadPs1 = read('ci/upload-internal-package.ps1')
  assert.match(uploadPs1, /\[switch\]\$RemoveArchived/)
  assert.match(uploadPs1, /if \(\$env:CODESIGN -eq '1'\)/)
  assert.match(uploadPs1, /TokenWorks-Nightly-\$Version-\$suffix/)
  assert.match(uploadPs1, /order_by=created_at&sort=desc/)
  assert.match(uploadPs1, /-NoProxy/)
  assert.match(uploadPs1, /if \(\$RemoveArchived -and \(Test-Path -LiteralPath \$archiveDir\)\)/)

  const buildWinPs1 = read('ci/build-official-test.ps1')
  assert.match(buildWinPs1, /foreach \(\$sub in @\("\$Output\/publish", "\$Output\/evidence"\)\)/)

  const buildLinuxSh = read('ci/build-official-test.sh')
  assert.match(buildLinuxSh, /rm -rf "\$output\/publish" "\$output\/evidence"/)

  if (process.platform === 'win32') {
    for (const rel of ['ci/upload-internal-package.ps1', 'ci/build-official-test.ps1', 'ci/build-desktop-release.ps1', 'tools/Build-Desktop.ps1']) {
      const fullPath = fileURLToPath(new URL(rel, ROOT))
      const parseCheck = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${fullPath.replace(/'/g, "''")}', [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.ToString() }; exit 1 }`,
        ],
        { encoding: 'utf8', windowsHide: true },
      )
      if (parseCheck.error?.code !== 'ENOENT') {
        assert.equal(parseCheck.status, 0, `${rel} PowerShell syntax check failed:\n${parseCheck.stderr}`)
      }
    }
  }
})

test('upload-internal-package.ps1 uploads via JOB-TOKEN, bypasses proxy, and removes temporary archive when pwsh is installed', async t => {
  const pwshProbe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (pwshProbe.error || pwshProbe.status !== 0) {
    t.skip('pwsh is not installed in this environment')
    return
  }

  const workRoot = mkdtempSync(join(tmpdir(), 'tw-internal-upload-'))
  const archiveRoot = join(workRoot, 'archive')
  const version = '0.2.207-test.20261207.500.39001'
  const versionDir = join(archiveRoot, version)
  mkdirSync(versionDir, { recursive: true })

  const suffix = process.platform === 'win32' ? 'win-x64-unsigned.exe' : 'linux-x86_64-unsigned.AppImage'
  const installerName = `TokenWorks-Dev-${version}-${suffix}`
  const installerPath = join(versionDir, installerName)
  if (process.platform === 'win32') {
    // Get-AuthenticodeSignature requires a valid PE binary to report NotSigned rather than UnknownError.
    const buildExe = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('ci/codesign-test-exe.ps1', ROOT)), '-Output', installerPath],
      { encoding: 'utf8', windowsHide: true },
    )
    assert.equal(buildExe.status, 0, `codesign-test-exe.ps1 failed:\n${buildExe.stderr}`)
  } else {
    writeFileSync(installerPath, Buffer.from('unsigned internal test installer payload'))
  }
  const payload = readFileSync(installerPath)
  const sha = createHash('sha256').update(payload).digest('hex')
  writeFileSync(join(versionDir, `${installerName}.sha256`), `${sha}  ${installerName}\n`)

  const uploaded = new Map()
  const server = createServer((req, res) => {
    if (req.headers['job-token'] !== 'synthetic-job-token') {
      res.writeHead(401)
      res.end('missing job-token')
      return
    }
    if (req.method === 'PUT') {
      const chunks = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        uploaded.set(req.url, Buffer.concat(chunks))
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ message: '201 Created' }))
      })
      return
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/v4/projects/99/packages?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify([{ id: 4321, name: 'tokenworks-dev', version }]))
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address()
    const scriptPath = fileURLToPath(new URL('ci/upload-internal-package.ps1', ROOT))
    // Must use async spawn so the current Node event loop can serve HTTP requests from the child process.
    const run = await new Promise((resolve, reject) => {
      const child = spawn('pwsh', ['-NoProfile', '-File', scriptPath, '-Version', version, '-RemoveArchived'], {
        cwd: workRoot,
        windowsHide: true,
        timeout: 30_000,
        env: {
          ...process.env,
          CODESIGN: '0',
          RELEASE_ARCHIVE: archiveRoot,
          CI_JOB_TOKEN: 'synthetic-job-token',
          CI_API_V4_URL: `http://127.0.0.1:${port}/api/v4`,
          CI_PROJECT_ID: '99',
          CI_PROJECT_URL: 'https://git.ustc.edu.cn/wangfeng/tokenworks',
          HTTP_PROXY: 'http://127.0.0.1:1',
          HTTPS_PROXY: 'http://127.0.0.1:1',
          http_proxy: 'http://127.0.0.1:1',
          https_proxy: 'http://127.0.0.1:1',
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout += chunk })
      child.stderr.on('data', chunk => { stderr += chunk })
      child.on('error', reject)
      child.on('close', status => resolve({ status, stdout, stderr }))
    })
    assert.equal(run.status, 0, `upload-internal-package.ps1 failed:\n${run.stdout}\n${run.stderr}`)
    assert.equal(uploaded.size, 2)
    assert.deepEqual(uploaded.get(`/api/v4/projects/99/packages/generic/tokenworks-dev/${version}/${installerName}`), payload)
    assert.equal(existsSync(versionDir), false, 'temporary archive directory should be removed when -RemoveArchived is set')
    const linkMd = readFileSync(join(workRoot, '.local/internal-package-link.md'), 'utf8')
    assert.match(linkMd, /https:\/\/git\.ustc\.edu\.cn\/wangfeng\/tokenworks\/-\/packages\/4321/)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(workRoot, { recursive: true, force: true })
  }
})
