// Run with the pinned Electron binary: electron tools/probes/probe-school-differential.mjs <official desktop repository>
// Differential download of a signed school installer through the official NsisUpdater and the desktop's HTTP
// executor, against a loopback server that, like the school cloud drive, answers single byte ranges and refuses
// multi-range requests with 416. Only inert bytes and process-local test keys are used; nothing is executed.
import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, randomBytes, sign, X509Certificate} from 'node:crypto'
import {once} from 'node:events'
import {access, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:https'
import {createRequire} from 'node:module'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {app} from 'electron'
import selfsigned from 'selfsigned'
import {qualificationSoftwareSource} from '../../edition/shared/software-update-protocol.mjs'
import {configureSchoolSoftwareFeed} from '../../edition/plugins/tokenworks-desktop/lib/software-update-feed.mjs'

// Pseudo-random blocks keep the content-defined chunks of the blockmap stable around an edit.
function payloads() {
  const blocks = Array.from({length:48}, () => randomBytes(256 * 1024))
  const before = Buffer.concat(blocks)
  const changed = blocks.slice()
  changed[20] = randomBytes(256 * 1024)
  changed.splice(31, 0, randomBytes(64 * 1024))
  return {before, after:Buffer.concat(changed)}
}

async function main() {
  const desktop = join(resolve(process.argv[2]), 'apps/desktop')
  const require = createRequire(join(desktop, 'package.json'))
  const {NsisUpdater} = require('electron-updater')
  const {Provider} = require('electron-updater/out/providers/Provider.js')
  const {getNetSession} = require('electron-updater/out/electronHttpExecutor.js')
  const {buildBlockMap} = createRequire(require.resolve('electron-builder'))('app-builder-lib/out/targets/blockmap/blockmap.js')
  const {DesktopUpdateHttpExecutor} = await import(pathToFileURL(join(desktop, 'lib/types/updates/electron-updater/http-executor.js')))
  const root = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '../../.local/software-differential-probe-'))
  app.setPath('userData', root)
  const {cert, private: key} = selfsigned.generate([{name:'commonName',value:'127.0.0.1'}], {keySize:2048,algorithm:'sha256'})
  const signer = generateKeyPairSync('ed25519')
  const {before, after} = payloads()
  const sha256 = createHash('sha256').update(after).digest('hex')
  const sha512 = createHash('sha512').update(after).digest('base64')
  const [installed, version] = ['1.0.0', '1.1.0']
  const fileName = `qualification-${version}.exe`
  const files = new Map()
  const served = {bytes:0, ranges:0, multi:0, full:0}
  const feed = createServer({cert,key}, (req, res) => {
    const file = files.get(req.url.split('?')[0])
    if (!file) { res.writeHead(404).end(); return }
    const range = req.headers.range
    if (!range) {
      if (file === after) { served.full++; served.bytes += file.length }
      res.setHeader('Content-Length', file.length)
      res.end(file)
      return
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(range)
    if (!match) { served.multi++; res.writeHead(416, {'Content-Range':`bytes */${file.length}`}).end(); return }
    const [start, end] = [Number(match[1]), Math.min(Number(match[2]), file.length - 1)]
    served.ranges++
    served.bytes += end - start + 1
    res.writeHead(206, {'Content-Range':`bytes ${start}-${end}/${file.length}`, 'Content-Length':end - start + 1, 'Accept-Ranges':'bytes'})
    res.end(file.subarray(start, end + 1))
  })
  try {
    await app.whenReady()
    feed.listen(0,'127.0.0.1'); await once(feed,'listening')
    const origin = 'https://127.0.0.1:'+feed.address().port
    const manifestPath = '/school/stable/latest-windows-amd64.json'
    const artifactPath = `/school/stable/${version}/${fileName}`
    const source = qualificationSoftwareSource({manifestURL:origin+manifestPath, publicKey:signer.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')})
    const body = Buffer.from(JSON.stringify({schemaVersion:1, distribution:'tokenworks-dev',channel:'stable',target:'windows-amd64',version,expiresAt:new Date(Date.now()+864e5).toISOString(),
      artifacts:[{flavor:'offline',shell:'electron',fileName,bytes:after.length,sha256,sha512,url:origin+artifactPath}]}))
    files.set(manifestPath, body)
    files.set(manifestPath+'.sig', Buffer.from(sign(null,body,signer.privateKey).toString('base64')))
    files.set(artifactPath, after)
    files.set(artifactPath+'.sha256', Buffer.from(sha256+' *'+fileName+'\n'))
    // Blockmaps as the release build writes them next to each installer.
    const blockmaps = join(root, 'blockmaps')
    await mkdir(blockmaps)
    for (const [name, bytes] of [['installed.exe', before], ['next.exe', after]]) await writeFile(join(blockmaps, name), bytes)
    await buildBlockMap(join(blockmaps, 'installed.exe'), 'gzip', join(blockmaps, 'installed.exe.blockmap'))
    await buildBlockMap(join(blockmaps, 'next.exe'), 'gzip', join(blockmaps, 'next.exe.blockmap'))
    files.set(artifactPath.replaceAll(version, installed)+'.blockmap', await readFile(join(blockmaps, 'installed.exe.blockmap')))
    files.set(artifactPath+'.blockmap', await readFile(join(blockmaps, 'next.exe.blockmap')))

    const network = getNetSession()
    const pin = new X509Certificate(cert).fingerprint256
    network.setCertificateVerifyProc((request, done) => done(request.hostname === '127.0.0.1' &&
      new X509Certificate(request.certificate.data).fingerprint256 === pin ? 0 : -2))
    const configPath = join(root, 'app-update.yml')
    await writeFile(configPath, 'updaterCacheDirName: test-cache\n')
    const cache = join(root, 'test-cache')
    const forbidden = () => { throw Error('The inert installer cannot be executed') }
    const updater = new NsisUpdater(undefined, {version:installed,name:'school-test',isPackaged:true,appUpdateConfigPath:configPath,
      userDataPath:root, baseCachePath:root, whenReady:async () => {}, quit:forbidden, relaunch:forbidden, onQuit:forbidden})
    updater.logger = null
    updater.autoDownload = updater.autoInstallOnAppQuit = false
    updater.quitAndInstall = forbidden
    updater.httpExecutor = new DesktopUpdateHttpExecutor(5000, undefined, origin)
    updater.channel = 'stable'
    const checks = configureSchoolSoftwareFeed({updater,Provider,source,currentVersion:installed,dataDirectory:root,fetchImpl:network.fetch.bind(network)})
    let progress = 0
    updater.on('download-progress', () => { progress++ })
    async function download() {
      await rm(join(cache, 'pending'), {recursive:true, force:true})
      Object.assign(served, {bytes:0, ranges:0, multi:0, full:0})
      assert.equal((await updater.checkForUpdates()).isUpdateAvailable, true)
      await checks.prepareDownload(version)
      const [path] = await updater.downloadUpdate()
      return path
    }

    // 1. The installer of the running version is in the updater cache, as the NSIS installer leaves it.
    await mkdir(cache, {recursive:true})
    await writeFile(join(cache, 'installer.exe'), before)
    // A blockmap saved by an earlier, never installed download must not be used for the installed installer.
    await writeFile(join(cache, 'current.blockmap'), await readFile(join(blockmaps, 'next.exe.blockmap')))
    let path = await download()
    assert.deepEqual(await readFile(path), after)
    await checks.verifyInstaller(version, path)
    assert.equal(served.multi, 0, 'no multi-range request')
    assert.equal(served.full, 0, 'installer not downloaded whole')
    assert.ok(served.ranges > 0 && served.bytes < after.length / 4, `differential transfer ${served.bytes} of ${after.length}`)
    assert.ok(progress > 0, 'progress reported')
    const differential = served.bytes

    // 2. A cached installer that is not the installed version assembles wrong bytes. electron-updater rejects them
    //    against the signed SHA-512 and downloads the whole installer in the same attempt.
    await writeFile(join(cache, 'installer.exe'), randomBytes(before.length))
    path = await download()
    assert.deepEqual(await readFile(path), after)
    await checks.verifyInstaller(version, path)
    assert.equal(served.full, 1, 'whole installer after a failed assembly')

    // 3. Bytes that still fail the signed SHA-256 (as the coordinator checks before install) drop the differential
    //    base, so later attempts cannot reuse it.
    await writeFile(join(cache, 'installer.exe'), before)
    await writeFile(path, randomBytes(after.length))
    await assert.rejects(checks.verifyInstaller(version, path), {code:'invalid-installer'})
    await assert.rejects(access(join(cache, 'installer.exe')))
    await assert.rejects(access(join(cache, 'current.blockmap')))
    console.log(`School differential download passed: ${differential} of ${after.length} bytes in single ranges, no multi-range request, ` +
      'a stale saved blockmap ignored, a mismatched cached installer caught by the signed SHA-512 and downloaded whole, ' +
      'a failed signed SHA-256 dropping the differential base. No installer executed.')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    feed.closeAllConnections(); feed.close()
    app.exit(process.exitCode ?? 0)
  }
}

void main().catch(error => { console.error(error); app.exit(1) })
