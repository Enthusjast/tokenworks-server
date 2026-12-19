import {createPublicKey,verify} from 'node:crypto'
import {compareVersions} from './content-update-protocol.mjs'
import {AuthenticodeError,windowsPublisher as parseWindowsPublisher} from './authenticode.mjs'

// Adapted from the school core's updater/signature.go and updater.go.
// Exact source commits, hashes and retained checks are in SOURCES.json.
export const SOFTWARE_MANIFEST_LIMIT=1024*1024
export const SOFTWARE_SIGNATURE_LIMIT=1024
export class SoftwareUpdateError extends Error {
  constructor(code){super(`School software update: ${code}`);this.code=code}
}
const fail=code=>{throw new SoftwareUpdateError(code)}
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const channel=value=>value==='stable'||value==='development'||value==='nightly'
function httpsURL(value) {
  if(typeof value!=='string'||value.trim()!==value||/[\x00-\x1f\\]|%2e|%2f|%5c|\/\.{1,2}(?:\/|$)/i.test(value))fail('invalid-url')
  let url
  try {url=new URL(value)}catch{fail('invalid-url')}
  try { decodeURIComponent(url.pathname) } catch { fail('invalid-url') }
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)fail('invalid-url')
  return url
}
function precedenceVersion(value) {
  // Match the semver limits in the packaged electron-updater before saving a floor.
  if (typeof value !== 'string' || value.length > 256) fail('invalid-version')
  const [version, metadata, extra] = value.split('+')
  if (extra !== undefined || (metadata !== undefined && !/^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/.test(metadata))) fail('invalid-version')
  try { compareVersions(version, version) } catch { fail('invalid-version') }
  if (version.split('-')[0].split('.').some(field => !Number.isSafeInteger(Number(field)))) fail('invalid-version')
  return version
}

/** Compare school software versions using SemVer precedence, including older release identities with build metadata. */
export function compareSoftwareVersions(left, right) {
  return compareVersions(precedenceVersion(left), precedenceVersion(right))
}

// Signed targets: the Windows NSIS installer, the Linux AppImage and (0.2.206 on) the macOS ZIP that Squirrel.Mac
// installs. Squirrel.Mac checks only the code signature of the new app, so without a signed manifest an older
// notarized archive could be offered under a higher version (audit 2026-11-24 U1).
// `runtime-linux-x64` is the headless Runtime's own tarball feed (tools/release/runtime-update-source.mjs): it is
// never an installer handoff, so requireInstallableRelease keeps rejecting it.
export const SOFTWARE_TARGETS=Object.freeze(['windows-amd64','linux-x64','darwin-arm64','runtime-linux-x64'])
const ARTIFACT={'windows-amd64':{flavor:'offline',extension:/\.(?:zip|exe)$/i},'linux-x64':{flavor:'appimage',extension:/\.AppImage$/},
  'darwin-arm64':{flavor:'zip',extension:/\.zip$/},'runtime-linux-x64':{flavor:'tarball',shell:'runtime',extension:/\.tar\.zst$/i}}

/** The signed target of the running platform, or undefined where the school feed does not apply. */
export function softwareTargetOf(platform,arch) {
  if(platform==='win32')return 'windows-amd64'
  if(platform==='linux'&&arch==='x64')return 'linux-x64'
  if(platform==='darwin'&&arch==='arm64')return 'darwin-arm64'
}

function rawPublicKey(value) {
  if(typeof value!=='string')fail('invalid-key')
  const raw=Buffer.from(value.trim(),'base64')
  if(raw.length!==32||raw.toString('base64')!==value.trim())fail('invalid-key')
  return createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'})
}

/** Read only the sealed publisher route and raw Ed25519 public key.
 * `backupPublicKey` is optional: a second key kept offline, accepted for the same manifests, so that a lost or
 * leaked signing key can be replaced by an update instead of a manual reinstall.
 * `windowsPublisher` is optional: when sealed, a downloaded Windows installer must also carry that publisher's
 * Authenticode signature (see authenticode.mjs), so the manifest key alone cannot ship an arbitrary program.
 * `target` selects the platform manifest beside the sealed one; it defaults to the target the sealed URL names.
 */
export function softwareUpdateSource({manifestURL,publicKey,backupPublicKey,windowsPublisher,distribution,target}) {
  const url=httpsURL(manifestURL),match=/^(.*)\/(stable|development|nightly)\/latest-(windows-amd64|linux-x64|darwin-arm64|runtime-linux-x64)\.json$/.exec(url.pathname)
  if(!match||typeof distribution!=='string'||!/^[a-z0-9][a-z0-9-]{0,79}$/.test(distribution))fail('invalid-source')
  const selected=target??match[3]
  if(!SOFTWARE_TARGETS.includes(selected))fail('invalid-source')
  const key=rawPublicKey(publicKey)
  const backup=backupPublicKey===undefined?undefined:rawPublicKey(backupPublicKey)
  if(backup&&backupPublicKey.trim()===publicKey.trim())fail('invalid-key')
  let publisher
  try {publisher=parseWindowsPublisher(windowsPublisher)}catch(error){if(error instanceof AuthenticodeError)fail(error.code);throw error}
  return {baseURL:url.origin+match[1],publicKey:key,...(backup?{backupPublicKey:backup}:{}),...(publisher?{windowsPublisher:publisher}:{}),distribution,target:selected, ...(match[2]==='nightly'?{channel:'nightly'}:{})}
}

/** An unsigned development installer can only exercise a loopback qualification feed. */
export function qualificationSoftwareSource({manifestURL,publicKey,target}) {
  const source = softwareUpdateSource({manifestURL, publicKey, distribution:'tokenworks-dev', target})
  const url = new URL(source.baseURL)
  if (url.hostname !== '127.0.0.1') fail('invalid-qualification-source')
  return {...source, qualificationOrigin:url.origin}
}

/** Keep signed artifact and checksum URLs in the same school channel prefix. */
export function softwareArtifactURL(source,selectedChannel,value) {
  const url=httpsURL(value),base=new URL(source.baseURL)
  if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname.replace(/\/$/,'')+'/'+selectedChannel+'/'))fail('untrusted-artifact')
  return url.href
}
function portableFile(value,extension) {
  return typeof value==='string'&&value.length>0&&value.length<=255&&
    !/[\x00-\x1f<>:"/\\|?*]/.test(value)&&!/[ .]$/.test(value)&&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)&&extension.test(value)
}
// Required: without an expiry an old signed manifest could be replayed forever and withhold security updates.
function expiry(value,now) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))fail('invalid-expiry')
  const time=Date.parse(value)
  const [,year,month,day]=/^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if(!Number.isFinite(time)||Number(month)<1||Number(month)>12||Number(day)<1||Number(day)>new Date(Date.UTC(Number(year),Number(month),0)).getUTCDate())fail('invalid-expiry')
  if(now>time)fail('expired')
}

/** Authenticate original manifest bytes before reading release metadata.
 * Legacy ZIP releases remain recognizable but are never NSIS install targets.
 * The caller persists the accepted version before offering a download.
 */
export function verifiedSoftwareRelease(body,signature,{source,selectedChannel,currentVersion,highestVersion,now=Date.now()}) {
  if(body.length>SOFTWARE_MANIFEST_LIMIT||signature.length>SOFTWARE_SIGNATURE_LIMIT)fail('oversized-manifest')
  if(!channel(selectedChannel)||(selectedChannel==='nightly')!==(source.channel==='nightly'))fail('invalid-channel')
  const text=signature.toString('utf8').trim(),bytes=Buffer.from(text,'base64')
  if(bytes.length!==64||bytes.toString('base64')!==text)fail('invalid-signature')
  if(![source.publicKey,source.backupPublicKey].some(key=>key!==undefined&&verify(null,body,key,bytes)))fail('invalid-signature')
  let manifest
  try {manifest=JSON.parse(body.toString('utf8'))}catch{fail('invalid-manifest')}
  if(!object(manifest)||manifest.schemaVersion!==1||manifest.distribution!==source.distribution||manifest.channel!==selectedChannel||manifest.target!==(source.target??'windows-amd64'))fail('wrong-edition')
  const kind=ARTIFACT[manifest.target]
  const version=precedenceVersion(manifest.version)
  const installed=precedenceVersion(currentVersion)
  if(selectedChannel==='stable'&&version.includes('-'))fail('prerelease-on-stable')
  if(selectedChannel==='nightly'&&!/^\d+\.\d+\.\d+-nightly\.\d{8}\.[1-9]\d*$/.test(version))fail('invalid-version')
  expiry(manifest.expiresAt,now)
  if(highestVersion!==null&&compareVersions(version,precedenceVersion(highestVersion))<0)fail('rollback')
  if(!Array.isArray(manifest.artifacts))fail('invalid-artifact')
  const artifacts=manifest.artifacts.filter(value=>object(value)&&value.flavor===kind.flavor)
  if(artifacts.length!==1)fail('invalid-artifact')
  const artifact=artifacts[0]
  if(artifact.shell!==(kind.shell??'electron')||!portableFile(artifact.fileName,kind.extension)||!Number.isSafeInteger(artifact.bytes)||artifact.bytes<1||typeof artifact.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(artifact.sha256))fail('invalid-artifact')
  const url=softwareArtifactURL(source,selectedChannel,artifact.url)
  let urlFile
  try {urlFile=decodeURIComponent(new URL(url).pathname.split('/').at(-1))}catch{fail('invalid-artifact')}
  if(urlFile!==artifact.fileName)fail('invalid-artifact')
  // Optional (0.2.204 on): electron-updater checks a differential download against the SHA-512. Earlier clients ignore it.
  // Required for macOS: MacUpdater checks the downloaded and the cached archive against it.
  if(manifest.target==='darwin-arm64'&&artifact.sha512===undefined)fail('invalid-artifact')
  if(artifact.sha512!==undefined&&(typeof artifact.sha512!=='string'||Buffer.from(artifact.sha512,'base64').length!==64||
    Buffer.from(artifact.sha512,'base64').toString('base64')!==artifact.sha512))fail('invalid-artifact')
  const sha256Url=softwareArtifactURL(source,selectedChannel,artifact.sha256Url??url+'.sha256')
  return {version:manifest.version,channel:selectedChannel,available:compareVersions(version,installed)>0,expiresAt:manifest.expiresAt,
    format:manifest.target==='runtime-linux-x64'?'runtime-tarball':manifest.target==='linux-x64'?'appimage':manifest.target==='darwin-arm64'?'mac-zip':artifact.fileName.toLowerCase().endsWith('.exe')?'nsis':'legacy-zip',
    artifact:{fileName:artifact.fileName,bytes:artifact.bytes,sha256:artifact.sha256.toLowerCase(),url,sha256Url,
      ...(artifact.sha512===undefined?{}:{sha512:artifact.sha512})}}
}

/**
 * 按需组件的签名清单（§12.3）：与发行清单同一把钥匙、同一个渠道、同一套过期规则；
 * 每个组件一个归档，文件名由版本和组件 id 决定，清单里的下载地址必须在渠道前缀之下。
 * 清单的版本必须正好是已装版本：组件路径按版本目录算，别的版本的组件装不进来。
 * @returns {{version: string, channel: string, expiresAt: string, components: {id: string, fileName: string, bytes: number, sha256: string, url: string, sha512?: string}[]}}
 */
export function verifiedComponentRelease(body,signature,{source,selectedChannel,currentVersion,now=Date.now()}) {
  if(body.length>SOFTWARE_MANIFEST_LIMIT||signature.length>SOFTWARE_SIGNATURE_LIMIT)fail('oversized-manifest')
  if(!channel(selectedChannel)||(selectedChannel==='nightly')!==(source.channel==='nightly'))fail('invalid-channel')
  const text=signature.toString('utf8').trim(),bytes=Buffer.from(text,'base64')
  if(bytes.length!==64||bytes.toString('base64')!==text)fail('invalid-signature')
  if(![source.publicKey,source.backupPublicKey].some(key=>key!==undefined&&verify(null,body,key,bytes)))fail('invalid-signature')
  let manifest
  try {manifest=JSON.parse(body.toString('utf8'))}catch{fail('invalid-manifest')}
  if(!object(manifest)||manifest.schemaVersion!==1||manifest.distribution!==source.distribution||manifest.channel!==selectedChannel||manifest.target!=='runtime-linux-x64')fail('wrong-edition')
  if(typeof manifest.version!=='string'||manifest.version!==currentVersion)fail('invalid-version')
  if(selectedChannel==='stable'&&manifest.version.includes('-'))fail('prerelease-on-stable')
  expiry(manifest.expiresAt,now)
  if(!Array.isArray(manifest.components)||manifest.components.length<1||manifest.components.length>64)fail('invalid-artifact')
  const seen=new Set()
  const components=manifest.components.map(entry=>{
    const id=entry?.id
    if(!object(entry)||typeof id!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)||seen.has(id))fail('invalid-artifact')
    seen.add(id)
    const fileName=`tokenworks-runtime-${manifest.version}-linux-x64.${id}.tar.zst`
    if(entry.fileName!==fileName||!portableFile(entry.fileName,/\.tar\.zst$/i)||!Number.isSafeInteger(entry.bytes)||entry.bytes<1||
      typeof entry.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(entry.sha256))fail('invalid-artifact')
    const url=softwareArtifactURL(source,selectedChannel,entry.url)
    let urlFile
    try {urlFile=decodeURIComponent(new URL(url).pathname.split('/').at(-1))}catch{fail('invalid-artifact')}
    if(urlFile!==fileName)fail('invalid-artifact')
    if(entry.sha512!==undefined&&(typeof entry.sha512!=='string'||Buffer.from(entry.sha512,'base64').length!==64||
      Buffer.from(entry.sha512,'base64').toString('base64')!==entry.sha512))fail('invalid-artifact')
    return {id,fileName,bytes:entry.bytes,sha256:entry.sha256.toLowerCase(),url,...(entry.sha512===undefined?{}:{sha512:entry.sha512})}
  })
  return {version:manifest.version,channel:selectedChannel,expiresAt:manifest.expiresAt,components}
}

/** The official installer handoff must never execute a legacy ZIP release. */
export function requireNsisRelease(release) {
  if(release.format!=='nsis')fail('legacy-installer')
  return release
}

/** The installer electron-updater hands off on the source's target: NSIS on Windows, the AppImage on Linux,
 * the ZIP that Squirrel.Mac installs on macOS. */
export function requireInstallableRelease(release,target='windows-amd64') {
  if(target==='linux-x64'){if(release.format!=='appimage')fail('legacy-installer');return release}
  if(target==='darwin-arm64'){if(release.format!=='mac-zip')fail('legacy-installer');return release}
  return requireNsisRelease(release)
}
