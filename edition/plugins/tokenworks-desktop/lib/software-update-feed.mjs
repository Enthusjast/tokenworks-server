import {createHash} from 'node:crypto'
import {lstat, mkdir, open, rm} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {writeFileAtomic} from './atomic-write.mjs'
import {AuthenticodeError, verifyAuthenticodePublisher} from './authenticode.mjs'
import {compareSoftwareVersions, requireInstallableRelease, SoftwareUpdateError, SOFTWARE_MANIFEST_LIMIT,
  SOFTWARE_SIGNATURE_LIMIT, verifiedSoftwareRelease} from './software-update-protocol.mjs'

// A redirect may go to the publisher's CDN. Each hop is a fresh, credential-free HTTPS request.
async function metadata(url, limit, fetchImpl, signal, qualificationOrigin, allowMissing = false) {
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetchImpl(url, {redirect: 'manual', credentials: 'omit', signal, headers: {'Cache-Control':'no-cache'}})
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) throw new SoftwareUpdateError('invalid-redirect')
      let next
      try { next = new URL(location, url) } catch { throw new SoftwareUpdateError('invalid-redirect') }
      if (next.protocol !== 'https:' || next.username || next.password || (qualificationOrigin && next.origin !== qualificationOrigin)) throw new SoftwareUpdateError('invalid-redirect')
      url = next.href
      continue
    }
    if (response.status !== 200) {
      await response.body?.cancel()
      if (allowMissing && response.status === 404) return null
      throw new SoftwareUpdateError('metadata-unavailable')
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      throw new SoftwareUpdateError('oversized-manifest')
    }
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > limit) throw new SoftwareUpdateError('oversized-manifest')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, length)
  }
  throw new SoftwareUpdateError('invalid-redirect')
}

async function readHighest(path) {
  let info
  try { info = await lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!info.isFile() || info.size > 4096) throw new SoftwareUpdateError('invalid-update-state')
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(4097)
    const {bytesRead} = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 4096) throw new SoftwareUpdateError('invalid-update-state')
    let saved
    try { saved = JSON.parse(buffer.toString('utf8', 0, bytesRead)) } catch { throw new SoftwareUpdateError('invalid-update-state') }
    if (saved?.schemaVersion !== 1 || typeof saved.version !== 'string' || !/^[a-f0-9]{64}$/.test(saved.sha256)) throw new SoftwareUpdateError('invalid-update-state')
    compareSoftwareVersions(saved.version, saved.version)
    return saved
  } finally { await file.close() }
}

async function remember(path, release) {
  await writeFileAtomic(path, JSON.stringify({schemaVersion:1, version:release.version, sha256:release.artifact.sha256})+'\n')
}

// The desktop owns this data directory. Concurrent checks can finish in either order.
const pendingWrites = new Map()
async function acceptRelease(path, release, signal) {
  const previous = pendingWrites.get(path) ?? Promise.resolve()
  const write = async () => {
    signal?.throwIfAborted()
    const highest = await readHighest(path)
    if (highest) {
      const order = compareSoftwareVersions(release.version, highest.version)
      if (order < 0) throw new SoftwareUpdateError('rollback')
      if (order === 0) {
        if (release.artifact.sha256 !== highest.sha256) throw new SoftwareUpdateError('version-reused')
        return
      }
    }
    await remember(path, release)
  }
  const operation = previous.then(write, write)
  pendingWrites.set(path, operation)
  try { await operation } finally {
    if (pendingWrites.get(path) === operation) pendingWrites.delete(path)
  }
}

/** Read the publisher's signed Windows, Linux or macOS releases. The development policy also considers stable releases. */
export async function checkSchoolSoftwareFeed({source, policy, currentVersion, dataDirectory, fetchImpl=fetch, signal}) {
  if (policy !== 'development' && policy !== 'stable') throw new SoftwareUpdateError('invalid-channel')
  const directory = join(dataDirectory, 'school-software-updates')
  await mkdir(directory, {recursive:true, mode:0o700})
  if (!(await lstat(directory)).isDirectory()) throw new SoftwareUpdateError('invalid-update-state')
  const scope = createHash('sha256').update(JSON.stringify([source.distribution,source.baseURL])).update(source.publicKey.export({format:'der',type:'spki'})).digest('hex')
  async function check(selectedChannel) {
    const path = join(directory, `${scope}-${selectedChannel}.json`)
    const url = `${source.baseURL}/${selectedChannel}/latest-${source.target ?? 'windows-amd64'}.json`
    // A missing manifest would otherwise freeze clients indefinitely ("up to date") without any key, sidestepping
    // expiresAt. Every published platform has a stable manifest, so stable never tolerates 404. A preview channel
    // (development, nightly) may simply never have been published; once this machine has accepted a release from it,
    // the manifest must stay.
    const body = await metadata(url, SOFTWARE_MANIFEST_LIMIT, fetchImpl, signal, source.qualificationOrigin, selectedChannel !== 'stable')
    if (body === null) {
      if (await readHighest(path)) throw new SoftwareUpdateError('metadata-unavailable')
      return null
    }
    const signature = await metadata(url+'.sig', SOFTWARE_SIGNATURE_LIMIT, fetchImpl, signal, source.qualificationOrigin)
    const release = verifiedSoftwareRelease(body, signature, {source,selectedChannel,currentVersion,highestVersion:null})
    await acceptRelease(path, release, signal)
    return release
  }
  const channels = source.channel === 'nightly' ? ['nightly'] : policy === 'development' ? ['stable','development'] : ['stable']
  const checked = await Promise.allSettled(channels.map(check))
  const releases = checked.filter(result => result.status === 'fulfilled' && result.value !== null).map(result => result.value)
  if (!releases.length) {
    const failure = checked.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    return null
  }
  return releases.reduce((best, next) => compareSoftwareVersions(next.version, best.version) > 0 ? next : best)
}

// A differential download rebuilds the new installer from the installed version's installer, which the NSIS
// installer copies into the updater cache as installer.exe, and that version's blockmap. electron-updater prefers
// the blockmap saved by its last download (current.blockmap) and only fetches the published one when it is absent;
// after a download that was never installed the saved one describes the wrong installer. It is therefore removed
// before every download, and both files are dropped when an assembled installer fails the signed hash, so the next
// attempt downloads the whole file.
const DIFFERENTIAL_BASE = ['installer.exe', 'current.blockmap']
async function forgetDifferentialBase(installer) {
  const pending = dirname(installer)
  if (basename(pending) !== 'pending') return
  await Promise.all(DIFFERENTIAL_BASE.map(name => rm(join(dirname(pending), name), {force:true})))
}

const fileInfo = artifact => ({url:artifact.url, sha2:artifact.sha256, ...(artifact.sha512 ? {sha512:artifact.sha512} : {}), size:artifact.bytes})

/** Install the signed static provider into the official electron-updater instance.
 * The caller supplies the pinned library's Provider constructor from the desktop app.
 * File resolution only accepts the candidate retained by this provider's own check.
 */
export function configureSchoolSoftwareFeed({updater, Provider, source, currentVersion, dataDirectory, fetchImpl=fetch, now=Date.now}) {
  let release
  function artifactFor(version) {
    if (!release || version !== release.version) throw new SoftwareUpdateError('stale-release')
    // A retained release outlives later failed checks; its signed expiry still bounds how long it may be installed.
    if (!(now() <= Date.parse(release.expiresAt))) throw new SoftwareUpdateError('expired')
    return release.artifact
  }
  class SchoolProvider extends Provider {
    constructor(_options, _updater, runtime) { super(runtime) }
    async getLatestVersion() {
      // A failed check (offline after resume, timeout, server error) keeps the last verified release and its info:
      // the desktop keeps offering that version, and electron-updater keeps the info it was given with it. Clearing
      // them here made the next download fail with stale-release until the user checked again by hand.
      const candidate = await checkSchoolSoftwareFeed({source, currentVersion, dataDirectory, fetchImpl,
        policy:updater.channel === 'nightly' ? 'development' : 'stable', signal:AbortSignal.timeout(20000)})
      if (!candidate || !candidate.available) {
        release = null
        this.info = null
        return {version:currentVersion, files:[]}
      }
      let next
      try { next = requireInstallableRelease(candidate, source.target) } catch (error) {
        // A newer signed release this desktop cannot install replaces the offer rather than leaving an older one.
        release = null
        this.info = null
        throw error
      }
      const {artifact, version} = next
      // electron-updater checks an assembled installer only against a SHA-512; without one, download it whole.
      // An AppImage is always downloaded whole: its embedded blockmap is not covered by the signed manifest.
      updater.disableDifferentialDownload = !artifact.sha512 || source.target === 'linux-x64'
      release = next
      this.info = {version, files:[fileInfo(artifact)]}
      return this.info
    }
    // The school cloud drive answers single byte ranges but refuses multi-range requests with 416.
    get isUseMultipleRangeRequest() { return false }
    /** Blockmaps sit next to each signed installer (`<installer>.blockmap`). They only choose which bytes to
     * reuse: the assembled installer must still match the signed SHA-256 before it can be installed. */
    getBlockMapFiles(baseUrl, oldVersion, newVersion) {
      const next = new URL(artifactFor(newVersion).url)
      if (String(baseUrl) !== next.href || oldVersion !== currentVersion || !next.pathname.includes(newVersion)) {
        throw new SoftwareUpdateError('stale-release')
      }
      return [new URL(next.pathname.split(newVersion).join(oldVersion)+'.blockmap', next), new URL(next.href+'.blockmap')]
    }
    resolveFiles(info) {
      if (info !== this.info) throw new SoftwareUpdateError('stale-release')
      const artifact = artifactFor(info.version)
      return [{url:new URL(artifact.url), info:fileInfo(artifact)}]
    }
  }
  updater.disableWebInstaller = true
  // Differential download reuses the installed version's installer; any failure there falls back to the full file.
  // Enabled per release by getLatestVersion when the signed manifest carries the installer's SHA-512.
  updater.disableDifferentialDownload = true
  updater.setFeedURL({provider:'custom', updateProvider:SchoolProvider})
  return {
    async prepareDownload(version) {
      const artifact = artifactFor(version)
      const cache = (await updater.getOrCreateDownloadHelper?.())?.cacheDir
      if (cache) await rm(join(cache, 'current.blockmap'), {force:true})
      const bytes = await metadata(artifact.sha256Url, 4096, fetchImpl, AbortSignal.timeout(20000), source.qualificationOrigin)
      const match = /^([a-f0-9]{64})\s+\*?([^\r\n]+)$/i.exec(bytes.toString('utf8').trim())
      if (!match || match[1].toLowerCase() !== artifact.sha256 || match[2] !== artifact.fileName) {
        throw new SoftwareUpdateError('invalid-checksum-sidecar')
      }
    },
    async verifyInstaller(version, path) {
      try {
        await verifyInstallerBytes(version, path)
        await verifyInstallerPublisher(path)
      } catch (error) {
        await forgetDifferentialBase(path).catch(() => {})
        throw error
      }
    },
  }
  // Windows only, and only when the build sealed a publisher: the installer the signed manifest names must also
  // carry the school's code-signing signature. The bytes were just matched to the signed SHA-256.
  async function verifyInstallerPublisher(path) {
    if ((source.target ?? 'windows-amd64') !== 'windows-amd64' || !source.windowsPublisher) return
    try { await verifyAuthenticodePublisher(path, source.windowsPublisher) } catch (error) {
      if (error instanceof AuthenticodeError) throw Object.assign(new SoftwareUpdateError('untrusted-publisher'), {cause:error})
      throw error
    }
  }
  async function verifyInstallerBytes(version, path) {
    const artifact = artifactFor(version)
    const file = await open(path, 'r')
    try {
      const info = await file.stat({bigint:true})
      if (!info.isFile() || info.size !== BigInt(artifact.bytes)) throw new SoftwareUpdateError('invalid-installer')
      const digest = createHash('sha256')
      const buffer = Buffer.allocUnsafe(256 * 1024)
      let length = 0
      while (length < artifact.bytes) {
        const {bytesRead} = await file.read(buffer)
        if (!bytesRead) throw new SoftwareUpdateError('invalid-installer')
        length += bytesRead
        digest.update(buffer.subarray(0, bytesRead))
      }
      const target = await lstat(path, {bigint:true})
      if (!target.isFile() || target.dev !== info.dev || target.ino !== info.ino || target.size !== info.size ||
          target.mtimeNs !== info.mtimeNs || target.ctimeNs !== info.ctimeNs || digest.digest('hex') !== artifact.sha256) {
        throw new SoftwareUpdateError('invalid-installer')
      }
    } finally { await file.close() }
  }
}
