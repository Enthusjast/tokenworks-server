// Run with the pinned Electron binary. Only inert bytes and process-local test keys are used.
import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign, X509Certificate} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {createServer} from 'node:https'
import {createRequire} from 'node:module'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {app} from 'electron'
import selfsigned from 'selfsigned'
import {qualificationSoftwareSource} from '../../edition/shared/software-update-protocol.mjs'
import {configureSchoolSoftwareFeed} from '../../edition/plugins/tokenworks-desktop/lib/software-update-feed.mjs'

async function main() {
  const desktop = join(resolve(process.argv[2]), 'apps/desktop')
  const require = createRequire(join(desktop, 'package.json'))
  const {NsisUpdater} = require('electron-updater')
  const {Provider} = require('electron-updater/out/providers/Provider.js')
  const {getNetSession} = require('electron-updater/out/electronHttpExecutor.js')
  const {DesktopUpdateHttpExecutor} = await import(pathToFileURL(join(desktop, 'lib/types/updates/electron-updater/http-executor.js')))
  const root = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '../../.local/software-feed-probe-'))
  app.setPath('userData', root)
  const {cert, private: key} = selfsigned.generate([{name:'commonName',value:'127.0.0.1'}], {keySize:2048,algorithm:'sha256'})
  const signer = generateKeyPairSync('ed25519')
  const payload = Buffer.from('This qualification payload is inert and must never be executed.\n')
  const sha256 = createHash('sha256').update(payload).digest('hex')
  const filename = 'qualification.exe'
  const version = '1.1.0'
  const files = new Map()
  let location
  let secondRequests = 0
  const second = createServer({cert,key}, (_req, res) => { secondRequests++; res.end(payload) })
  const feed = createServer({cert,key}, (req, res) => {
    const file = files.get(req.url.split('?')[0])
    if (!file) { res.writeHead(404).end(); return }
    if (location && req.url.includes(filename) && !req.url.includes('.sha256')) res.setHeader('Location', location)
    res.setHeader('Content-Length', file.length)
    res.end(file)
  })
  try {
    await app.whenReady()
    for (const server of [second, feed]) { server.listen(0,'127.0.0.1'); await once(server,'listening') }
    const origin = 'https://127.0.0.1:'+feed.address().port
    const manifestPath = '/school/stable/latest-windows-amd64.json'
    const artifactPath = '/school/stable/'+filename
    const source = qualificationSoftwareSource({manifestURL:origin+manifestPath, publicKey:signer.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')})
    const body = Buffer.from(JSON.stringify({schemaVersion:1, distribution:'tokenworks-dev',channel:'stable',target:'windows-amd64',version,expiresAt:new Date(Date.now()+864e5).toISOString(),
      artifacts:[{flavor:'offline',shell:'electron',fileName:filename,bytes:payload.length,sha256,url:origin+artifactPath}]}))
    files.set(manifestPath, body)
    files.set(manifestPath+'.sig', Buffer.from(sign(null,body,signer.privateKey).toString('base64')))
    files.set(artifactPath, payload)
    files.set(artifactPath+'.sha256', Buffer.from(sha256+' *'+filename+'\n'))
    const network = getNetSession()
    const pin = new X509Certificate(cert).fingerprint256
    network.setCertificateVerifyProc((request, done) => done(request.hostname === '127.0.0.1' &&
      new X509Certificate(request.certificate.data).fingerprint256 === pin ? 0 : -2))
    const configPath = join(root, 'app-update.yml')
    await writeFile(configPath, 'updaterCacheDirName: test-cache\n')
    const forbidden = () => { throw Error('The inert installer cannot be executed') }
    const updater = new NsisUpdater(undefined, {version:'1.0.0',name:'school-test',isPackaged:true,appUpdateConfigPath:configPath,
      userDataPath:root, baseCachePath:root, whenReady:async () => {}, quit:forbidden, relaunch:forbidden, onQuit:forbidden})
    updater.logger = null
    updater.autoDownload = updater.autoInstallOnAppQuit = false
    updater.quitAndInstall = forbidden
    updater.httpExecutor = new DesktopUpdateHttpExecutor(5000, undefined, origin)
    updater.channel = 'stable'
    const checks = configureSchoolSoftwareFeed({updater,Provider,source,currentVersion:'1.0.0',dataDirectory:root,fetchImpl:network.fetch.bind(network)})
    assert.equal((await updater.checkForUpdates()).isUpdateAvailable,true)
    await checks.prepareDownload(version)
    location = 'https://127.0.0.1:'+second.address().port+'/outside'
    await assert.rejects(updater.downloadUpdate(), /redirect refused/)
    assert.equal(secondRequests,0)
    location = undefined
    const [path] = await updater.downloadUpdate()
    assert.equal(path,updater.installerPath)
    assert.deepEqual(await readFile(path),payload)
    await checks.verifyInstaller(version,path)
    await writeFile(path,Buffer.alloc(payload.length))
    await assert.rejects(checks.verifyInstaller(version,path), {code:'invalid-installer'})
    console.log('School NsisUpdater qualification passed: signed check, sidecar, denied 200 Location, real HTTPS download, cache identity and same-size tamper rejection. No installer executed.')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    for (const server of [feed, second]) { server.closeAllConnections(); server.close() }
    app.exit(process.exitCode ?? 0)
  }
}

void main().catch(error => { console.error(error); app.exit(1) })
