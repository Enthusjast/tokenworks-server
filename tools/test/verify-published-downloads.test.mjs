// tools/release/verify-published-downloads.mjs against a fixture update repository and a local HTTP server. The checker only
// accepts https URLs; the injected fetch maps https://id.ustc.edu.cn and https://pan.ustc.edu.cn onto the local server,
// so redirects still carry the real https Locations and no request leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { planPublished, verifyPublished } from '../release/verify-published-downloads.mjs'

const tool = fileURLToPath(new URL('../release/verify-published-downloads.mjs', import.meta.url))
const now = Date.parse('2026-11-28T00:00:00Z')
const inDays = days => new Date(now + days * 864e5).toISOString()
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const keys = { desktop: [publicKey], legacy: [publicKey], content: [publicKey] }
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const sha512 = bytes => createHash('sha512').update(bytes).digest('base64')
const link = id => `https://pan.ustc.edu.cn/seafile/seafhttp/f/${id}/`
const version = '0.2.205'
const files = {
  exe: { name: `TokenWorks-${version}-win-x64.exe`, id: 'aa01', bytes: Buffer.alloc(3 * 1024 * 1024 + 17, 'w') },
  appImage: { name: `TokenWorks-${version}-linux-x86_64.AppImage`, id: 'bb02', bytes: Buffer.from('linux appimage bytes') },
  zip: { name: `TokenWorks-${version}-mac-arm64.zip`, id: 'cc03', bytes: Buffer.from('mac update zip bytes') },
  dmg: { name: `TokenWorks-${version}-mac-arm64.dmg`, id: 'dd04', bytes: Buffer.from('mac dmg bytes') },
}

function write(root, relative, content) {
  mkdirSync(dirname(join(root, relative)), { recursive: true })
  writeFileSync(join(root, relative), content)
}
const signed = (root, relative, value) => {
  const document = Buffer.from(JSON.stringify(value, null, 2))
  write(root, relative, document)
  write(root, `${relative}.sig`, `${sign(null, document, privateKey).toString('base64')}\n`)
}
// 两个公开地址：0.2.205 及更早读 id，0.2.206 起读新域名；两份清单只差地址前缀。
const ID = 'https://id.ustc.edu.cn/tokenworks/desktop', TW = 'https://tokenworks.ustc.edu.cn/desktop'
const artifact = (file, flavor, base = ID) => ({ flavor, shell: 'electron', fileName: file.name, bytes: file.bytes.length, sha256: sha256(file.bytes), sha512: sha512(file.bytes),
  url: `${base}/stable/${version}/${file.name}`, sha256Url: `${base}/stable/${version}/${file.name}.sha256` })

function fixture({ migrationExpires = inDays(24 + 30), contentExpires = inDays(365) } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'tokenworks-updates-fixture-'))
  const desktop = '/claude/tokenworks-updates/desktop/stable'
  const routes = {
    [`${desktop}/${version}/${files.exe.name}`]: files.exe.id,
    [`${desktop}/${version}/${files.appImage.name}`]: files.appImage.id,
    [`${desktop}/linux-x64/${files.appImage.name}`]: files.appImage.id,
    [`${desktop}/mac-arm64/${files.zip.name}`]: files.zip.id,
    '/claude/tokenworks-updates/stable/download/TokenWorks-macos-arm64.dmg': files.dmg.id,
    '/claude/tokenworks-updates/stable/download/TokenWorks-windows-x64-setup.exe': files.exe.id,
    '/claude/tokenworks-updates/stable/download/TokenWorks-linux-x64.AppImage': files.appImage.id,
  }
  write(repo, 'nginx/tokenworks-updates-map.conf', `map $uri $tokenworks_update_redirect {\n    default "";\n${Object.entries(routes).map(([route, id]) => `    ${route} ${link(id)};`).join('\n')}\n}\n`)
  const manifest = (target, file, flavor, base) => ({ schemaVersion: 1, distribution: 'tokenworks-desktop', channel: 'stable', version, target,
    publishedAt: inDays(-6), expiresAt: inDays(84), artifacts: [artifact(file, flavor, base)] })
  for (const [base, dir] of [[ID, 'static/desktop'], [TW, 'static/desktop-tw']]) {
    signed(repo, `${dir}/stable/latest-windows-amd64.json`, manifest('windows-amd64', files.exe, 'offline', base))
    signed(repo, `${dir}/stable/latest-linux-x64.json`, manifest('linux-x64', files.appImage, 'appimage', base))
  }
  for (const file of [files.exe, files.appImage, files.dmg]) write(repo, `static/desktop/stable/${version}/${file.name}.sha256`, `${sha256(file.bytes)}  ${file.name}`)
  const yml = file => `version: ${version}\nfiles:\n  - url: ${file.name}\n    sha512: ${sha512(file.bytes)}\n    size: ${file.bytes.length}\npath: ${file.name}\nsha512: ${sha512(file.bytes)}\nreleaseDate: '2026-11-22T10:20:47.683Z'\n`
  write(repo, 'static/desktop/stable/mac-arm64/stable-mac.yml', yml(files.zip))
  write(repo, 'static/desktop/stable/linux-x64/stable-linux.yml', yml(files.appImage))
  signed(repo, 'static/stable/latest-migration.json', { schemaVersion: 1, product: 'tokenworks', channel: 'stable', state: 'remind', targetVersion: '0.2.201',
    publishedAt: inDays(-6), expiresAt: migrationExpires, artifacts: {
      'windows-x64': { kind: 'installer', url: link(files.exe.id), fileName: files.exe.name, sha256: sha256(files.exe.bytes), bytes: files.exe.bytes.length },
      'macos-arm64': { kind: 'link', url: link(files.dmg.id), sha256: sha256(files.dmg.bytes), bytes: files.dmg.bytes.length },
      'linux-x64': { kind: 'link', url: link(files.appImage.id), sha256: sha256(files.appImage.bytes), bytes: files.appImage.bytes.length } } })
  const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, publisher: 'ustc-tokenworks', channel: 'stable', revision: 5, publishedAt: inDays(-1), expiresAt: contentExpires }))
  write(repo, 'content/v2/stable/latest.json', JSON.stringify({ schemaVersion: 1, payload: payload.toString('base64url'), signature: sign(null, payload, privateKey).toString('base64url') }))
  return { repo, routes }
}

// The "internet": nginx answers 302 from the routes, the cloud drive 302s each share link once more, then serves bytes.
async function internet(routes, { cloud = {}, redirects = {}, insecureHop = false } = {}) {
  const requests = []
  const server = createServer((request, response) => {
    const [, host, ...rest] = request.url.split('/')
    const path = `/${rest.join('/')}`
    requests.push(`${host}${path}`)
    if (host === 'id.ustc.edu.cn' || host === 'tokenworks.ustc.edu.cn') {
      const route = host === 'tokenworks.ustc.edu.cn' ? path.replace(/^\/desktop\//, '/claude/tokenworks-updates/desktop/')
        : path.startsWith('/doc/') ? path.slice(4) : path.replace(/^\/tokenworks\/desktop\//, '/claude/tokenworks-updates/desktop/')
      const id = redirects[route] ?? routes[route]
      if (!id) return response.writeHead(404).end()
      return response.writeHead(302, { location: link(id) }).end()
    }
    if (host === 'pan.ustc.edu.cn') {
      const share = /^\/seafile\/seafhttp\/f\/([0-9a-f]+)\/$/.exec(path)
      if (share) return response.writeHead(302, { location: insecureHop ? `http://pan.ustc.edu.cn/files/${share[1]}` : `/files/${share[1]}` }).end()
      const id = /^\/files\/([0-9a-f]+)$/.exec(path)?.[1]
      const bytes = cloud[id] ?? Object.values(files).find(file => file.id === id)?.bytes
      if (!bytes) return response.writeHead(404).end()
      response.writeHead(200, { 'content-length': bytes.length })
      for (let offset = 0; offset < bytes.length; offset += 64 * 1024) response.write(bytes.subarray(offset, offset + 64 * 1024))
      return response.end()
    }
    response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const fetch = (url, init) => {
    const parsed = new URL(url)
    // Only the two public hosts are mapped; anything else (or plain http) would leave the machine, so refuse it here too.
    if (parsed.protocol !== 'https:' || !['id.ustc.edu.cn', 'tokenworks.ustc.edu.cn', 'pan.ustc.edu.cn'].includes(parsed.host)) throw Error(`unexpected request ${url}`)
    return globalThis.fetch(`http://127.0.0.1:${port}/${parsed.host}${parsed.pathname}${parsed.search}`, init)
  }
  return { fetch, requests, close: () => new Promise(resolve => server.close(resolve)) }
}

const quiet = () => {}

test('published files that match the signed manifests and checksum files pass', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes)
  try {
    const { problems, results } = await verifyPublished(repo, { keys, now, fetch: net.fetch, log: quiet })
    assert.deepEqual(problems, [])
    assert.equal(results.length, 4)
    // Every fixed entry and per-version URL was asked for its redirect; each share link was downloaded once.
    for (const route of Object.keys(routes)) assert.ok(net.requests.some(request => request.endsWith(route.replace('/claude/tokenworks-updates/desktop/', '/tokenworks/desktop/'))), route)
    // 新域名上的版本地址同样核对了 302。
    for (const route of Object.keys(routes).filter(route => route.includes('/desktop/'))) {
      assert.ok(net.requests.includes(`tokenworks.ustc.edu.cn${route.replace('/claude/tokenworks-updates/desktop/', '/desktop/')}`), route)
    }
    for (const file of Object.values(files)) assert.equal(net.requests.filter(request => request === `pan.ustc.edu.cn/files/${file.id}`).length, 1)
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('a swapped AppImage in the cloud is reported against every expected hash', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes, { cloud: { [files.appImage.id]: Buffer.from('linux appimage BYTES') } })
  try {
    const { problems } = await verifyPublished(repo, { keys, now, fetch: net.fetch, log: quiet })
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0], new RegExp(`${files.appImage.name}.*内容与发布时不一致`))
    assert.match(problems[0], /latest-linux-x64\.json（签名）/)
    assert.match(problems[0], /SHA-512 与 static\/desktop\/stable\/linux-x64\/stable-linux\.yml/)
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('a swapped DMG behind the fixed Mac entry is caught through the migration manifest and the .sha256', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes, { cloud: { [files.dmg.id]: Buffer.from('not the notarized dmg') } })
  try {
    const { problems } = await verifyPublished(repo, { keys, now, fetch: net.fetch, log: quiet })
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0], /mac-arm64\.dmg.*latest-migration\.json（签名）.*\.dmg\.sha256/)
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('nginx redirecting a fixed entry somewhere other than the map is reported', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes, { redirects: { '/claude/tokenworks-updates/stable/download/TokenWorks-linux-x64.AppImage': 'ee05' } })
  try {
    const { problems } = await verifyPublished(repo, { keys, now, fetch: net.fetch, log: quiet })
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0], /TokenWorks-linux-x64\.AppImage 跳到 .*ee05.*服务器上的跳转表与更新仓库不一致/)
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('a redirect to plain http is refused, not followed', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes, { insecureHop: true })
  try {
    const { problems } = await verifyPublished(repo, { keys, now, fetch: net.fetch, log: quiet })
    assert.equal(problems.length, 4)
    for (const problem of problems) assert.match(problem, /下载失败：只接受 HTTPS 地址：http:\/\/pan\.ustc\.edu\.cn/)
    assert.ok(!net.requests.some(request => request.includes('/files/')))
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('manifests expiring within the window fail; --no-download checks only that, without the network', async () => {
  const { repo } = fixture({ migrationExpires: inDays(23), contentExpires: inDays(-1) })
  try {
    const fetch = () => { throw Error('no network expected') }
    const { problems } = await verifyPublished(repo, { keys, now, fetch, noDownload: true, log: quiet })
    assert.equal(problems.length, 2, problems.join('\n'))
    assert.match(problems.join('\n'), /static\/stable\/latest-migration\.json 将于 .*剩 23 天，不足 30 天/)
    assert.match(problems.join('\n'), /content\/v2\/stable\/latest\.json 已于 .* 过期/)
    const relaxed = await verifyPublished(repo, { keys, now, fetch, noDownload: true, days: 7, log: quiet })
    assert.deepEqual(relaxed.problems.filter(problem => problem.includes('migration')), [])
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('--dry-run prints the plan and makes no request', async () => {
  const { repo } = fixture()
  try {
    const lines = []
    const fetch = () => { throw Error('no network expected') }
    const { problems, plan } = await verifyPublished(repo, { keys, now, fetch, dryRun: true, log: line => lines.push(line) })
    assert.deepEqual(problems, [])
    assert.equal(plan.targets.length, 4)
    assert.match(lines.join('\n'), /https:\/\/id\.ustc\.edu\.cn\/doc\/claude\/tokenworks-updates\/stable\/download\/TokenWorks-macos-arm64\.dmg/)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('a manifest with a bad signature is not trusted for expected hashes', () => {
  const { repo } = fixture()
  try {
    write(repo, 'static/desktop/stable/latest-linux-x64.json.sig', `${Buffer.alloc(64).toString('base64')}\n`)
    const plan = planPublished(repo, { keys, now })
    assert.match(plan.manifestProblems.join('\n'), /latest-linux-x64\.json 的签名无效/)
    const appImage = plan.targets.find(entry => entry.fileNames.has(files.appImage.name))
    assert.ok(![...appImage.sha256.keys()].some(source => source.includes('static/desktop/stable/latest-linux-x64.json')))
    assert.ok(appImage.sha256.size > 0)   // still covered by the .sha256 file, the migration manifest and the new-domain copy
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('the two domains\' manifests must both exist, stay under their own prefix and differ only in addresses', () => {
  const { repo } = fixture()
  try {
    assert.deepEqual(planPublished(repo, { keys, now }).manifestProblems, [])
    const manifest = (base, extra = {}) => ({ schemaVersion: 1, distribution: 'tokenworks-desktop', channel: 'stable', version, target: 'linux-x64',
      publishedAt: inDays(-6), expiresAt: inDays(84), artifacts: [artifact(files.appImage, 'appimage', base)], ...extra })
    // 新域名那份写成了 id 的地址：0.2.206 起的客户端不会装。
    signed(repo, 'static/desktop-tw/stable/latest-linux-x64.json', manifest(ID))
    assert.match(planPublished(repo, { keys, now }).manifestProblems.join('\n'), /desktop-tw\/stable\/latest-linux-x64\.json：.* 的地址不在 https:\/\/tokenworks\.ustc\.edu\.cn\/desktop\/stable\/ 下/)
    // 只在一边续了期。
    signed(repo, 'static/desktop-tw/stable/latest-linux-x64.json', manifest(TW, { expiresAt: inDays(90) }))
    assert.match(planPublished(repo, { keys, now }).manifestProblems.join('\n'), /除地址外不一致/)
    // 新域名缺一份。
    rmSync(join(repo, 'static/desktop-tw/stable/latest-linux-x64.json'))
    assert.match(planPublished(repo, { keys, now }).manifestProblems.join('\n'), /static\/desktop-tw\/stable\/latest-linux-x64\.json 不存在/)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('disagreeing expected hashes are reported before anything is downloaded', () => {
  const { repo } = fixture()
  try {
    write(repo, `static/desktop/stable/${version}/${files.exe.name}.sha256`, `${'0'.repeat(64)}  ${files.exe.name}`)
    const plan = planPublished(repo, { keys, now })
    assert.match(plan.problems.join('\n'), /TokenWorks-0\.2\.205-win-x64\.exe 的 sha256 在各处不一致/)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('the command line rejects a missing repository argument', () => {
  const result = spawnSync(process.execPath, [tool], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /用法/)
})

// A share link whose body breaks after the first chunk, the way undici reports a dropped connection ("terminated").
function dropping(fetch, id, times) {
  let dropped = 0
  return async (url, init) => {
    const response = await fetch(url, init)
    if (!url.endsWith(`/files/${id}`) || dropped >= times) return response
    dropped++
    const reader = response.body.getReader()
    const body = new ReadableStream({
      async pull(controller) {
        const { value } = await reader.read()
        controller.enqueue(value)
        await reader.cancel()
        controller.error(new TypeError('terminated'))
      },
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }
}

test('a download cut off once is fetched again and then checked; cut off twice it is reported', async () => {
  const { repo, routes } = fixture()
  const net = await internet(routes)
  try {
    const lines = []
    const once = await verifyPublished(repo, { keys, now, fetch: dropping(net.fetch, files.dmg.id, 1), log: line => lines.push(line) })
    assert.deepEqual(once.problems, [])
    assert.ok(lines.some(line => line.includes('下载中断（terminated），重下一次')), lines.join('\n'))
    assert.equal(net.requests.filter(request => request === `pan.ustc.edu.cn/files/${files.dmg.id}`).length, 2)

    const twice = await verifyPublished(repo, { keys, now, fetch: dropping(net.fetch, files.dmg.id, 2), log: quiet })
    assert.equal(twice.problems.length, 1, twice.problems.join('\n'))
    assert.match(twice.problems[0], new RegExp(`${files.dmg.name}.*下载失败：terminated`))
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})

test('an HTTP error or a swapped file is not downloaded a second time', async () => {
  const { repo, routes } = fixture()
  const missing = { ...files.appImage, id: 'f00d' }
  const net = await internet(routes, { cloud: { [files.exe.id]: Buffer.from('swapped installer') } })
  try {
    const gone = (url, init) => net.fetch(url.replace(`/files/${files.dmg.id}`, `/files/${missing.id}`), init)
    const { problems } = await verifyPublished(repo, { keys, now, fetch: gone, log: quiet })
    assert.ok(problems.some(problem => /HTTP 404/.test(problem)), problems.join('\n'))
    assert.ok(problems.some(problem => problem.includes(`${files.exe.name}`) && problem.includes('内容与发布时不一致')), problems.join('\n'))
    assert.equal(net.requests.filter(request => request === `pan.ustc.edu.cn/files/${files.exe.id}`).length, 1)
    assert.equal(net.requests.filter(request => request === `pan.ustc.edu.cn/files/${missing.id}`).length, 1)
  } finally { await net.close(); rmSync(repo, { recursive: true, force: true }) }
})
