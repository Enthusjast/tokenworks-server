import test from 'node:test'
import assert from 'node:assert/strict'
import {access, mkdir, mkdtemp, open, rename, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fixture} from './software-update-fixture.mjs'
import {checkSchoolSoftwareFeed, configureSchoolSoftwareFeed} from '../lib/software-update-feed.mjs'

async function school(t, target) {
  const f = fixture(target)
  const responses = new Map()
  const dataDirectory = await mkdtemp(join(tmpdir(), 'school-feed-'))
  t.after(() => rm(dataDirectory, {recursive:true, force:true}))
  const options = {source:f.source, currentVersion:'0.2.108', dataDirectory, fetchImpl:async (url, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'manual')
    return responses.get(url)?.clone() ?? new Response(null, {status:404})
  }}
  function publish(channel, version, changes = {}) {
    const manifest = {...f.manifest, channel, version, expiresAt:'2099-01-01T00:00:00Z', artifacts:[{
      ...f.artifact, url:f.artifact.url.replace('/stable/', '/' + channel + '/'), ...changes,
    }]}
    const url = f.source.baseURL + '/' + channel + '/latest-' + f.source.target + '.json'
    const [body, signature] = f.signed(manifest)
    responses.set(url, new Response(body))
    responses.set(url + '.sig', new Response(signature))
    return url
  }
  return {options, responses, publish, artifact:f.artifact, check:(policy='stable') => checkSchoolSoftwareFeed({...options, policy})}
}

test('a second check reads the accepted release floor and rejects rollback or changed bytes', async t => {
  const f = await school(t)
  f.publish('stable', '0.2.110')
  assert.equal((await f.check()).version, '0.2.110')
  f.publish('stable', '0.2.109')
  await assert.rejects(f.check(), {code:'rollback'})
  f.publish('stable', '0.2.110+another', {sha256:'0'.repeat(64)})
  await assert.rejects(f.check(), {code:'version-reused'})
})

test('development considers both signed channels while stable ignores preview releases', async t => {
  const f = await school(t)
  f.publish('development', '0.2.111-rc.1')
  f.publish('stable', '0.2.110')
  assert.equal((await f.check('development')).version, '0.2.111-rc.1')
  assert.equal((await f.check()).version, '0.2.110')
})

test('a missing stable manifest is an error, not "up to date"', async t => {
  const f = await school(t)
  await assert.rejects(f.check(), {code:'metadata-unavailable'})
  await assert.rejects(f.check('development'), {code:'metadata-unavailable'})
  const url = f.publish('stable', '0.2.110')
  assert.equal((await f.check()).version, '0.2.110')
  f.responses.delete(url)
  await assert.rejects(f.check(), {code:'metadata-unavailable'})
})

test('a preview channel may be missing only until this machine has accepted a release from it', async t => {
  const f = await school(t)
  f.publish('stable', '0.2.110')
  assert.equal((await f.check('development')).version, '0.2.110')
  const url = f.publish('development', '0.2.111-rc.1')
  assert.equal((await f.check('development')).version, '0.2.111-rc.1')
  f.responses.delete(url)
  f.responses.delete(f.publish('stable', '0.2.110'))
  await assert.rejects(f.check('development'), {code:'metadata-unavailable'})
})

test('a nightly source tolerates a missing manifest before its first release and not after', async t => {
  const f = await school(t)
  const source = {...f.options.source, channel:'nightly'}
  const check = () => checkSchoolSoftwareFeed({...f.options, source, policy:'development'})
  assert.equal(await check(), null)
  const url = f.publish('nightly', '0.2.111-nightly.20261211.1')
  assert.equal((await check()).version, '0.2.111-nightly.20261211.1')
  f.responses.delete(url)
  await assert.rejects(check(), {code:'metadata-unavailable'})
})

test('versions outside electron-updater limits cannot poison the saved release floor', async t => {
  const f = await school(t)
  for (const version of ['0.2.109+' + 'a'.repeat(4096), '9007199254740992.0.0']) {
    f.publish('stable', version)
    await assert.rejects(f.check(), {code:'invalid-version'})
  }
  f.publish('stable', '0.2.110')
  assert.equal((await f.check()).version, '0.2.110')
})

test('a slower signed response cannot overwrite a newer concurrent check', async t => {
  const f = await school(t)
  const signatureStarted = Promise.withResolvers()
  const resume = Promise.withResolvers()
  f.publish('stable', '0.2.109')
  const slow = checkSchoolSoftwareFeed({...f.options, policy:'stable', fetchImpl:async (url, init) => {
    const response = await f.options.fetchImpl(url, init)
    if (url.endsWith('.sig')) { signatureStarted.resolve(); await resume.promise }
    return response
  }})
  await signatureStarted.promise
  f.publish('stable', '0.2.110')
  try { assert.equal((await f.check()).version, '0.2.110') } finally { resume.resolve() }
  await assert.rejects(slow, {code:'rollback'})
  f.publish('stable', '0.2.109')
  await assert.rejects(f.check(), {code:'rollback'})
})

test('an unsigned response or insecure redirect cannot produce a download candidate', async t => {
  const f = await school(t)
  const url = f.publish('stable', '0.2.109')
  f.responses.delete(url + '.sig')
  await assert.rejects(f.check(), {code:'metadata-unavailable'})
  f.responses.set(url, Response.redirect('http://cdn.example/manifest', 302))
  await assert.rejects(f.check(), {code:'invalid-redirect'})
  f.responses.set(url, new Response(null, {status:302, headers:{location:'http://[::1'}}))
  await assert.rejects(f.check(), {code:'invalid-redirect'})
})

test('provider resolves only the retained signed file and clears it after a legacy release', async t => {
  const f = await school(t)
  let provider
  const updater = {channel:'latest', setFeedURL(config) { provider = new config.updateProvider() }}
  configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}})
  f.publish('stable', '0.2.109')
  const info = await provider.getLatestVersion()
  assert.throws(() => provider.resolveFiles({...info}), {code:'stale-release'})
  const [file] = provider.resolveFiles(info)
  assert.equal(file.url.href, info.files[0].url)
  assert.equal(file.info.sha2, info.files[0].sha2)
  const repeated = await provider.getLatestVersion()
  assert.throws(() => provider.resolveFiles(info), {code:'stale-release'})
  f.publish('stable', '0.2.110', {fileName:'legacy.zip', url:f.options.source.baseURL+'/stable/legacy.zip'})
  await assert.rejects(provider.getLatestVersion(), {code:'legacy-installer'})
  assert.throws(() => provider.resolveFiles(repeated), {code:'stale-release'})
})

test('a failed later check keeps the verified release, so the offered download still works', async t => {
  const f = await school(t)
  const version = '0.2.109'
  let failure
  const fetchImpl = (url, init) => failure?.() ?? f.options.fetchImpl(url, init)
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
  const checks = configureSchoolSoftwareFeed({...f.options, fetchImpl, updater, Provider:class {}})
  f.publish('stable', version)
  f.responses.set(f.artifact.url+'.sha256', new Response(f.artifact.sha256+' *'+f.artifact.fileName+'\n'))
  const info = await updater.provider.getLatestVersion()
  // Offline after resume, a server error, then a timeout: each automatic check fails while the offer stays on screen.
  for (failure of [() => Promise.reject(new TypeError('fetch failed')), async () => new Response(null, {status:503}),
    () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))]) {
    await assert.rejects(updater.provider.getLatestVersion())
    failure = undefined
    await checks.prepareDownload(version)
    assert.equal(updater.provider.resolveFiles(info)[0].url.href, f.artifact.url)
  }
  // A successful check replaces the retained release; the info electron-updater kept from before is then stale.
  f.publish('stable', '0.2.110')
  await updater.provider.getLatestVersion()
  await assert.rejects(checks.prepareDownload(version), {code:'stale-release'})
  assert.throws(() => updater.provider.resolveFiles(info), {code:'stale-release'})
})

test('a retained release is refused once its signed manifest has expired', async t => {
  const f = await school(t)
  const version = '0.2.109'
  let clock = Date.parse('2098-12-31T23:59:59Z')
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
  const checks = configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}, now:() => clock})
  f.publish('stable', version)
  f.responses.set(f.artifact.url+'.sha256', new Response(f.artifact.sha256+' *'+f.artifact.fileName+'\n'))
  const info = await updater.provider.getLatestVersion()
  await checks.prepareDownload(version)
  clock = Date.parse('2099-01-01T00:00:01Z')
  await assert.rejects(checks.prepareDownload(version), {code:'expired'})
  assert.throws(() => updater.provider.resolveFiles(info), {code:'expired'})
  await assert.rejects(checks.verifyInstaller(version, join(f.options.dataDirectory, 'missing.exe')), {code:'expired'})
})

test('download sidecar and actual installer bytes are bound to the signed candidate', async t => {
  const f = await school(t)
  const version = '0.2.109'
  const bytes = Buffer.from('synthetic installer')
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
  const checks = configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}})
  f.publish('stable', version, {bytes:bytes.length})
  await updater.provider.getLatestVersion()
  const {url, sha256, fileName} = f.artifact
  f.responses.set(url+'.sha256', new Response(sha256+'  other.exe'))
  await assert.rejects(checks.prepareDownload(version), {code:'invalid-checksum-sidecar'})
  f.responses.set(url+'.sha256', new Response(sha256+' *'+fileName+'\n'))
  await checks.prepareDownload(version)
  const path = join(f.options.dataDirectory, fileName)
  await writeFile(path, bytes)
  await checks.verifyInstaller(version, path)
  await writeFile(path, Buffer.alloc(bytes.length))
  await assert.rejects(checks.verifyInstaller(version, path), {code:'invalid-installer'})
  await writeFile(path, bytes.subarray(1))
  await assert.rejects(checks.verifyInstaller(version, path), {code:'invalid-installer'})
  await writeFile(path, bytes)
  const handle = await open(path)
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const read = prototype.read
  const swap = t.mock.method(prototype, 'read', async function (...args) {
    swap.mock.restore()
    await rename(path, path+'.original')
    await writeFile(path, Buffer.alloc(bytes.length))
    return read.apply(this, args)
  })
  await assert.rejects(checks.verifyInstaller(version, path), {code:'invalid-installer'})
})

test('differential download uses single ranges and the blockmaps next to the installed and signed installers', async t => {
  const f = await school(t)
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
  configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}})
  assert.equal(updater.disableDifferentialDownload, true)
  assert.equal(updater.disableWebInstaller, true)
  assert.equal(updater.provider.isUseMultipleRangeRequest, false)
  // Without a signed SHA-512 electron-updater cannot check an assembled installer: whole download only.
  f.publish('stable', '0.2.109')
  assert.equal((await updater.provider.getLatestVersion()).files[0].sha512, undefined)
  assert.equal(updater.disableDifferentialDownload, true)
  const sha512 = Buffer.alloc(64, 7).toString('base64')
  f.publish('stable', '0.2.109', {sha512})
  const info = await updater.provider.getLatestVersion()
  assert.equal(info.files[0].sha512, sha512)
  assert.equal(updater.disableDifferentialDownload, false)
  f.publish('stable', '0.2.109', {sha512:'not base64'})
  await assert.rejects(updater.provider.getLatestVersion(), {code:'invalid-artifact'})
  f.publish('stable', '0.2.109', {sha512})
  await updater.provider.getLatestVersion()
  const url = new URL(info.files[0].url)
  const [installed, next] = updater.provider.getBlockMapFiles(url, '0.2.108', '0.2.109')
  assert.equal(next.href, url.href + '.blockmap')
  assert.equal(installed.href, url.href.replaceAll('0.2.109', '0.2.108') + '.blockmap')
  assert.equal(new URL(installed).origin, url.origin)
  // Only the retained signed installer, and only from the running version.
  assert.throws(() => updater.provider.getBlockMapFiles(new URL(url.href + '?x'), '0.2.108', '0.2.109'), {code:'stale-release'})
  assert.throws(() => updater.provider.getBlockMapFiles(url, '0.2.107', '0.2.109'), {code:'stale-release'})
  assert.throws(() => updater.provider.getBlockMapFiles(url, '0.2.108', '0.2.110'), {code:'stale-release'})
})

test('a stale saved blockmap is dropped before download and a failed assembly forgets the differential base', async t => {
  const f = await school(t)
  const version = '0.2.109'
  const bytes = Buffer.from('synthetic installer')
  const cache = join(f.options.dataDirectory, 'updater-cache')
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() },
    async getOrCreateDownloadHelper() { return {cacheDir:cache} }}
  const checks = configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}})
  f.publish('stable', version, {bytes:bytes.length})
  await updater.provider.getLatestVersion()
  const {url, sha256, fileName} = f.artifact
  f.responses.set(url+'.sha256', new Response(sha256+'  '+fileName+'\n'))
  await mkdir(join(cache, 'pending'), {recursive:true})
  for (const name of ['installer.exe', 'current.blockmap']) await writeFile(join(cache, name), 'base')
  await checks.prepareDownload(version)
  await assert.rejects(access(join(cache, 'current.blockmap')))
  await access(join(cache, 'installer.exe'))
  const path = join(cache, 'pending', fileName)
  await writeFile(path, bytes)
  await writeFile(join(cache, 'current.blockmap'), 'next')
  await checks.verifyInstaller(version, path)
  await access(join(cache, 'installer.exe'))
  await access(join(cache, 'current.blockmap'))
  await writeFile(path, Buffer.alloc(bytes.length))
  await assert.rejects(checks.verifyInstaller(version, path), {code:'invalid-installer'})
  for (const name of ['installer.exe', 'current.blockmap']) await assert.rejects(access(join(cache, name)))
})

test('a Linux source reads the signed AppImage manifest and never the Windows one', async t => {
  const f = await school(t, 'linux-x64')
  f.publish('stable', '0.2.205')
  const release = await f.check()
  assert.equal(release.format, 'appimage')
  assert.equal(release.artifact.fileName, f.artifact.fileName)
  assert.ok(!f.responses.has(f.options.source.baseURL + '/stable/latest-windows-amd64.json'))
})

test('a macOS source reads only the signed ZIP manifest and checks the archive before Squirrel.Mac gets it', async t => {
  const {createHash} = await import('node:crypto')
  const f = await school(t, 'darwin-arm64')
  const bytes = Buffer.from('synthetic macOS archive')
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  f.publish('stable', '0.2.206', {bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex'), sha512,
    url:f.artifact.url.replace('TokenWorks-0.2.109', 'TokenWorks-0.2.206'), fileName:'TokenWorks-0.2.206-mac-arm64.zip'})
  assert.ok(!f.responses.has(f.options.source.baseURL + '/stable/latest-windows-amd64.json'))
  const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
  const checks = configureSchoolSoftwareFeed({...f.options, updater, Provider:class {}})
  const info = await updater.provider.getLatestVersion()
  assert.equal(info.version, '0.2.206')
  // MacUpdater checks the download (and a cached archive) against this SHA-512 and may reuse update.zip blocks.
  assert.deepEqual(info.files.map(file => [file.url, file.sha512, file.size]), [[f.options.source.baseURL + '/stable/mac-arm64/TokenWorks-0.2.206-mac-arm64.zip', sha512, bytes.length]])
  assert.equal(updater.disableDifferentialDownload, false)
  const [oldMap, newMap] = updater.provider.getBlockMapFiles(new URL(info.files[0].url), '0.2.108', '0.2.206')
  assert.equal(oldMap.href, f.options.source.baseURL + '/stable/mac-arm64/TokenWorks-0.2.108-mac-arm64.zip.blockmap')
  assert.equal(newMap.href, info.files[0].url + '.blockmap')
  const path = join(f.options.dataDirectory, 'TokenWorks-0.2.206-mac-arm64.zip')
  await writeFile(path, bytes)
  await checks.verifyInstaller('0.2.206', path)
  await writeFile(path, Buffer.alloc(bytes.length))
  await assert.rejects(checks.verifyInstaller('0.2.206', path), {code:'invalid-installer'})
})

test('with a sealed publisher, a Windows installer must also carry that publisher\'s code signature', async t => {
  const {createHash} = await import('node:crypto')
  const {windowsPublisher} = await import('../lib/authenticode.mjs')
  const {chain, PUBLISHER, signedImage, unsignedImage} = await import('./authenticode-fixture.mjs')
  const keys = chain()
  const publisher = windowsPublisher({...PUBLISHER, trustedKeys:[keys.rootKey]})
  async function verify(target, bytes, sealed = publisher) {
    const f = await school(t, target)
    const options = {...f.options, source:{...f.options.source, ...(sealed ? {windowsPublisher:sealed} : {})}}
    const updater = {channel:'stable', setFeedURL(config) { this.provider = new config.updateProvider() }}
    const checks = configureSchoolSoftwareFeed({...options, updater, Provider:class {}})
    f.publish('stable', '0.2.109', {bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex')})
    await updater.provider.getLatestVersion()
    const path = join(options.dataDirectory, f.artifact.fileName)
    await writeFile(path, bytes)
    return checks.verifyInstaller('0.2.109', path)
  }
  await verify('windows-amd64', signedImage(unsignedImage(), keys))
  // The signed manifest names these bytes, but nobody signed the program itself.
  await assert.rejects(verify('windows-amd64', unsignedImage()), {code:'untrusted-publisher'})
  await assert.rejects(verify('windows-amd64', signedImage(unsignedImage(), chain())), {code:'untrusted-publisher'})
  // Builds without a sealed publisher (development, qualification) and Linux AppImages are not affected.
  await verify('windows-amd64', unsignedImage(), null)
  await verify('linux-x64', unsignedImage())
})
