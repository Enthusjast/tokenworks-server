import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isBlockedAddress, privateTargetError, resolvePublicTarget } from '../../edition/plugins/dsh-literature/src/core/private-network.ts'
import { officeOutputPath } from '../../edition/plugins/dsh-knowledge-studio/packages/artifact-services/lib/official-office.js'
import { removeTempBundleDir } from '../../edition/plugins/dsh-knowledge-studio/packages/artifact-services/lib/remotion.js'
import { TaskJournal } from '../../edition/plugins/dsh-knowledge-studio/lib/task-journal.js'
import * as mermaidHost from '../../edition/plugins/dsh-mermaid/lib/index.js'

const ROOT = new URL('../../', import.meta.url)

test('dsh-literature: private-network blocks IPv6 transition/special ranges and hex-mapped IPv4', async () => {
  const blocked = [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::', '::1', '::7f00:1', '::127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:0001',
    '::ffff:0:7f00:1', '64:ff9b::127.0.0.1', '64:ff9b:1::1', '100::1', '2001::1', '2001:db8::1', '2002:7f00:0001::1',
    'fc00::1', 'fd00::1', 'fe80::1', 'fe80::1%eth0', 'fec0::1', 'ff02::1', '', 'not-an-ip',
  ]
  for (const addr of blocked) {
    assert.equal(isBlockedAddress(addr), true, `should block ${addr}`)
  }
  const allowed = ['202.38.64.1', '8.8.8.8', '2001:da8::1', '::ffff:8.8.8.8', '::ffff:0808:0808', '203.0.113.10']
  for (const addr of allowed) {
    assert.equal(isBlockedAddress(addr), false, `should allow ${addr}`)
  }
  const ok = await resolvePublicTarget('https://arxiv.example/', async () => [{ address: '202.38.64.1', family: 4 }])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.addresses, [{ address: '202.38.64.1', family: 4 }])
  assert.match(await privateTargetError('https://evil.example/', async () => [{ address: '::ffff:7f00:1', family: 6 }]), /blocked/)
})

test('dsh-literature: source code enforces archive path safety, throttle reservation, readBounded wrapping, effect cleanup and entity/id parsing', async () => {
  const extractSrc = await readFile(new URL('edition/plugins/dsh-literature/src/core/extract.ts', ROOT), 'utf8')
  assert.match(extractSrc, /path\.includes\('\\\\'\)/)
  assert.match(extractSrc, /path\.includes\(':'\)/)
  assert.match(extractSrc, /path\.includes\('\\0'\)/)

  const toolSrc = await readFile(new URL('edition/plugins/dsh-literature/src/tool/index.ts', ROOT), 'utf8')
  assert.match(toolSrc, /isSafeArchivePath\(file\.path\)/)
  assert.match(toolSrc, /ctx\.fs\.contains\(baseTarget,\s*target\)/)

  const coreSrc = await readFile(new URL('edition/plugins/dsh-literature/src/core/index.ts', ROOT), 'utf8')
  assert.match(coreSrc, /const slot = Math\.max\(now,\s*next\)\s*\r?\n\s*next = slot \+ rateLimitMs/)

  const httpSrc = await readFile(new URL('edition/plugins/dsh-literature/src/core/http.ts', ROOT), 'utf8')
  assert.match(httpSrc, /pinnedRequest\(/)
  assert.match(httpSrc, /reader\.releaseLock\(\)/)
  assert.match(httpSrc, /try\s*\{\s*\r?\n\s*bytes = new Uint8Array\(await readBounded\(/)

  const arxivIndex = await readFile(new URL('edition/plugins/dsh-literature/src/arxiv/index.ts', ROOT), 'utf8')
  assert.match(arxivIndex, /ctx\.effect\(\(\) => ctx\.literature\.registerSource\(/)
  const dblpIndex = await readFile(new URL('edition/plugins/dsh-literature/src/dblp/index.ts', ROOT), 'utf8')
  assert.match(dblpIndex, /ctx\.effect\(\(\) => ctx\.literature\.registerSource\(/)

  const arxivSrc = await readFile(new URL('edition/plugins/dsh-literature/src/arxiv/source.ts', ROOT), 'utf8')
  const idMatch = arxivSrc.match(/const match = (\/.+\/u)\.exec\(id\)/)
  assert.ok(idMatch)
  const re = new RegExp(idMatch[1].slice(1, -2), 'u')
  assert.equal(re.exec('http://arxiv.org/abs/solv-int/9905001v2')?.[1], 'solv-int/9905001')
  assert.equal(re.exec('https://arxiv.org/abs/2510.10008v1')?.[1], '2510.10008')
  assert.equal(re.exec('https://arxiv.org/abs/2510.10008')?.[1], '2510.10008')

  const dblpSrc = await readFile(new URL('edition/plugins/dsh-literature/src/dblp/source.ts', ROOT), 'utf8')
  assert.ok(!dblpSrc.includes(".replace(/&amp;/gu, '&')\n    .replace(/&lt;/gu, '<')"), 'must decode HTML entities in a single pass')
})

test('dsh-knowledge-studio: officeOutputPath rejects escaping paths, non-file leaves and symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tw-office-out-'))
  const outside = await mkdtemp(join(tmpdir(), 'tw-office-outside-'))
  try {
    const valid = await officeOutputPath(dir, 'nested/report.docx')
    assert.ok(valid.endsWith('report.docx'))

    await assert.rejects(officeOutputPath(dir, '../escape.docx'), /outside/)
    await assert.rejects(officeOutputPath(dir, '.'), /file/)

    await mkdir(join(dir, 'existing-dir'))
    await assert.rejects(officeOutputPath(dir, 'existing-dir'), /regular file/)

    await writeFile(join(dir, 'not-a-dir'), 'x')
    await assert.rejects(officeOutputPath(dir, 'not-a-dir/out.docx'), /directory/)

    // Try symlink test when host OS allows symlink creation without admin elevation.
    let symlinkCreated = false
    const danglingLink = join(dir, 'dangling.docx')
    try {
      await symlink(join(outside, 'target.docx'), danglingLink)
      symlinkCreated = true
    } catch {
      // Windows without Developer Mode may disallow file symlinks.
    }
    if (symlinkCreated) {
      await assert.rejects(officeOutputPath(dir, 'dangling.docx'), /symbolic link/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('dsh-knowledge-studio: TaskJournal writes atomically without leaking .tmp files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tw-task-journal-'))
  try {
    const journal = new TaskJournal(id => join(dir, `${id}.json`))
    await Promise.all([
      journal.write('ws1', { id: 't1', status: 'running' }),
      journal.write('ws1', { id: 't2', status: 'done' }),
    ])
    await journal.flush()
    const saved = await journal.read('ws1')
    assert.deepEqual(saved, { id: 't2', status: 'done' })
    const entries = await readdir(dir)
    assert.deepEqual(entries, ['ws1.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('dsh-knowledge-studio: preview/workbook python hardening and export cleanup checks', async () => {
  const previewPy = await readFile(new URL('edition/plugins/dsh-knowledge-studio/packages/artifact-services/python/dsh_office/documents/render_preview.py', ROOT), 'utf8')
  assert.match(previewPy, /SAFE_IMAGE_MIME_RE/)
  assert.match(previewPy, /HEX_COLOR_RE/)
  assert.match(previewPy, /validate_ooxml_archive\(path\)/)
  assert.ok(!previewPy.includes('image/svg+xml'), 'must not allow SVG in raster data URL allowlist')

  const inspectPy = await readFile(new URL('edition/plugins/dsh-knowledge-studio/packages/artifact-services/python/dsh_office/spreadsheets/inspect_workbook.py', ROOT), 'utf8')
  const editPy = await readFile(new URL('edition/plugins/dsh-knowledge-studio/packages/artifact-services/python/dsh_office/spreadsheets/edit_workbook.py', ROOT), 'utf8')
  assert.match(inspectPy, /validate_ooxml_archive\(input_path\)/)
  assert.match(inspectPy, /except DocumentsSkillError as exc:/)
  assert.match(editPy, /validate_ooxml_archive\(input_path\)/)
  assert.match(editPy, /except DocumentsSkillError as exc:/)

  // Verify removeTempBundleDir removes only strict tmpdir descendants and ignores empty/CWD/non-tmpdir paths.
  const bundleTmp = await mkdtemp(join(tmpdir(), 'tw-remotion-bundle-'))
  removeTempBundleDir(bundleTmp)
  await assert.rejects(readdir(bundleTmp), /ENOENT/)
  removeTempBundleDir('')
  removeTempBundleDir('.')
  removeTempBundleDir(tmpdir())
  assert.ok((await readdir(process.cwd())).length > 0)

  const studioExport = await readFile(new URL('edition/plugins/dsh-knowledge-studio/lib/studio-export.js', ROOT), 'utf8')
  assert.match(studioExport, /exportDocument\(artifact,directory,'pptx',\{signal\}\)/)
  assert.match(studioExport, /exportDocument\(artifact,directory,'html',\{signal\}\)/)
  assert.match(studioExport, /renderOfficePreview\(file\.path,signal\)/)
  assert.match(studioExport, /finally \{await rm\(conversionDirectory,\{recursive:true,force:true\}\)\.catch\(\(\)=>\{\}\)\}/)

  const videoPoster = await readFile(new URL('edition/plugins/dsh-knowledge-studio/lib/video-poster.js', ROOT), 'utf8')
  assert.match(videoPoster, /unlink\(temporary\)\.catch\(\(\)=>\{\}\)/)
})

test('dsh-mermaid: malformed percent-encoding returns HTTP 400 instead of throwing URIError', async () => {
  const routes = []
  const ctx = {
    effect: fn => fn(),
    webServer: {
      register: route => {
        routes.push(route)
        return () => {}
      },
    },
  }
  // Register routes only if mermaid package is resolvable; otherwise verify handler directly via source fallback.
  let registered = false
  try {
    mermaidHost.apply(ctx, {})
    registered = true
  } catch (err) {
    if (err?.code !== 'MODULE_NOT_FOUND') throw err
  }
  if (registered) {
    const prefix = routes.find(r => r.kind === 'prefix')
    assert.ok(prefix)
    let status = 0
    let ended = false
    await prefix.handler({ url: '/mermaid-dist/%E0%A4%A' }, {
      writeHead: code => { status = code },
      end: () => { ended = true },
    })
    assert.equal(status, 400)
    assert.equal(ended, true)
  } else {
    const src = await readFile(new URL('edition/plugins/dsh-mermaid/lib/index.js', ROOT), 'utf8')
    assert.match(src, /try\s*\{\s*\r?\n\s*pathname = decodeURIComponent/)
    assert.match(src, /res\.writeHead\(400\)/)
  }
})

test('dsh-mermaid: client retries after script load error, guards early dispose, and preserves flash button text', async () => {
  const clientSrc = await readFile(new URL('edition/plugins/dsh-mermaid/lib/client.js', ROOT), 'utf8')
  let factoryModule
  const scripts = []
  const observerInstances = []
  let configResolve

  const head = {
    children: [],
    append(node) {
      node._parent = this
      this.children.push(node)
      if (node.tagName === 'SCRIPT') scripts.push(node)
    },
  }
  const body = {
    hasAttribute: () => false,
    querySelectorAll: () => [],
    append: () => {},
  }
  const doc = {
    documentElement: { lang: 'zh' },
    head,
    body,
    getElementById: () => null,
    contains: () => true,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = v },
        remove() {
          if (this._parent) {
            const i = this._parent.children.indexOf(this)
            if (i >= 0) this._parent.children.splice(i, 1)
          }
        },
        append() {},
        addEventListener() {},
      }
    },
  }
  const win = {
    __ModuleLoader__: {
      load(entry) { factoryModule = entry.factory(() => ({})) },
    },
    setTimeout,
    clearTimeout,
  }
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb
      this.disconnected = false
      observerInstances.push(this)
    }
    observe() {}
    disconnect() { this.disconnected = true }
  }
  const fakeFetch = () => new Promise(resolve => {
    configResolve = () => resolve({ ok: true, json: async () => ({ theme: 'auto' }) })
  })

  new Function('window', 'document', 'MutationObserver', 'fetch', 'navigator', clientSrc)(
    win, doc, FakeMutationObserver, fakeFetch, { language: 'zh' },
  )

  // 1. Disposing before loadConfig resolves must never instantiate MutationObservers.
  const cleanups = []
  factoryModule.apply({
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
  })
  for (const cleanup of cleanups) cleanup()
  configResolve()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(observerInstances.length, 0, 'early dispose must prevent creating MutationObservers')

  // 2. Verify flash() rapid double-click preservation and loadMermaid retry reset in client source.
  assert.match(clientSrc, /if \(mermaidPromise === pending\) mermaidPromise = void 0/)
  assert.match(clientSrc, /const flashState = \/\* @__PURE__ \*\/ new WeakMap\(\)/)
  assert.match(clientSrc, /theme refresh failed/)
})
