// Browser discovery never starts a process or downloads anything. Only an explicit
// launch may hydrate the pinned browser, outside the read-only app installation.
import {createHash} from 'node:crypto'
import {createWriteStream, existsSync, lstatSync, readFileSync, realpathSync, statSync} from 'node:fs'
import {mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, isAbsolute, join, relative, sep} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {text} from 'node:stream/consumers'
import {fileURLToPath} from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url).replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')))
const platformKeys = {'win32-x64': 'win64', 'linux-x64': 'linuxX64', 'darwin-arm64': 'macArm64'}
let manifest
function assetFor(platform, arch) {
  const key = platformKeys[platform + '-' + arch]
  if (!key) return
  if (!manifest) {
    const lock = join(root, 'media-browser.lock.json')
    // The source checkout shares the edition lock. Never search outside an installed package.
    const source = root.endsWith(join('dsh-knowledge-studio', 'packages', 'artifact-services'))
    const path = source && !existsSync(lock) ? join(root, '../../../../desktop/media-browser.lock.json') : lock
    if (!existsSync(path)) return
    manifest = JSON.parse(readFileSync(path, 'utf8'))
  }
  return key === 'win64' ? manifest : manifest[key]
}

function bundled(asset, platform) {
  // macOS preserves Chrome's framework symlinks outside the per-file runtime inventory.
  return join(root, platform === 'darwin' ? '../../../../../media-browser' : 'media/browser', asset.executable)
}
const nativeAsset = assetFor(process.platform, process.arch)
export const bundledBrowser = nativeAsset && bundled(nativeAsset, process.platform)

function cacheRoot(environment) {
  const home = environment.DSH_HOME
  return join(home && isAbsolute(home) ? home : join(homedir(), '.tokenworks-dev'), 'browser-cache')
}

function isFile(path) {
  try { return !!path && isAbsolute(path) && statSync(path).isFile() } catch { return false }
}

function systemPaths(environment, platform) {
  if (platform === 'win32') {
    const roots = [environment['ProgramFiles(x86)'], environment.ProgramFiles, environment.LOCALAPPDATA].filter(Boolean)
    return [...roots.map(dir => join(dir, 'Microsoft/Edge/Application/msedge.exe')),
      ...roots.map(dir => join(dir, 'Google/Chrome/Application/chrome.exe'))]
  }
  if (platform === 'darwin') return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  if (platform === 'linux') return ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  return []
}

function installed(directory, asset) {
  try {
    if (!lstatSync(directory).isDirectory()) return
    const target = join(directory, asset.executable)
    if (!inside(realpathSync(directory), realpathSync(target)) || !isFile(target)) return
    const marker = join(directory, '.verified')
    if (lstatSync(marker).isFile() && readFileSync(marker, 'utf8') === asset.sha256) return target
  } catch { /* missing or incomplete cache */ }
}

export function findMediaBrowser({environment = process.env, platform = process.platform, arch = process.arch, explicit, pinnedOnly = false} = {}) {
  if (!pinnedOnly) {
    const candidate = [explicit, environment.DSH_MEDIA_BROWSER, environment.ECNU_AGENT_REMOTION_BROWSER,
      ...systemPaths(environment, platform)].find(isFile)
    if (candidate) return candidate
  }
  const asset = assetFor(platform, arch)
  if (!asset) return
  const supplied = bundled(asset, platform)
  return isFile(supplied) ? supplied : installed(join(cacheRoot(environment), asset.sha256), asset)
}

export function canPrepareBrowser({platform = process.platform, arch = process.arch} = {}) {
  return !!assetFor(platform, arch)
}

function inside(parent, target) {
  const path = relative(parent, target)
  return path && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

// Only extract archives that passed the pinned SHA-256 check. Write regular
// files into an empty private directory before publishing any framework links.
async function extractBrowser(archive, directory, signal) {
  const {openPromise} = await import('yauzl')
  await mkdir(directory, {mode: 0o700})
  const root = await realpath(directory)
  const links = []
  const zip = await openPromise(archive, {strictFileNames: true})
  let total = 0
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const target = join(root, entry.fileName)
      const mode = entry.externalFileAttributes >>> 16
      total += entry.uncompressedSize
      if (total > 2 * 1024 ** 3 || !inside(root, target)) throw Error('浏览器组件目录或大小异常。')
      if (entry.fileName.endsWith('/')) {
        await mkdir(target, {recursive: true, mode: 0o700})
        continue
      }
      await mkdir(dirname(target), {recursive: true, mode: 0o700})
      if ((mode & 0o170000) === 0o120000) {
        if (process.platform !== 'darwin' || entry.uncompressedSize > 4096) throw Error('浏览器组件链接异常。')
        const link = await text(await zip.openReadStreamPromise(entry))
        if (isAbsolute(link) || !inside(root, join(dirname(target), link))) throw Error('浏览器组件链接超出安装目录。')
        links.push({target, link})
        continue
      }
      const input = await zip.openReadStreamPromise(entry)
      await pipeline(input, createWriteStream(target, {flags: 'wx', mode: mode & 0o111 ? 0o700 : 0o600}), {signal})
    }
  } finally {
    zip.close()
  }
  for (const {target, link} of links) await symlink(link, target)
  for (const {target} of links) {
    if (!inside(root, await realpath(target))) throw Error('浏览器组件链接超出安装目录。')
  }
}

async function install(asset, parent, signal) {
  const destination = join(parent, asset.sha256)
  await mkdir(parent, {recursive: true, mode: 0o700})
  if (!lstatSync(parent).isDirectory()) throw Error('浏览器缓存路径无效。')
  const stage = await mkdtemp(join(parent, '.prepare-'))
  try {
    const archive = join(stage, 'chrome.zip')
    const response = await fetch(asset.url, {signal, redirect: 'error'})
    if (!response.ok || !response.body) throw Error('浏览器组件下载失败，请检查网络或安装离线完整包。')
    const hash = createHash('sha256')
    let bytes = 0
    await pipeline(response.body, async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length
        if (bytes > 512 * 1024 * 1024) throw Error('浏览器安装包超出大小限制。')
        hash.update(chunk)
        yield chunk
      }
    }, createWriteStream(archive, {flags: 'wx', mode: 0o600}), {signal})
    if (hash.digest('hex') !== asset.sha256) throw Error('浏览器组件 SHA-256 校验失败。')
    signal.throwIfAborted()
    const payload = join(stage, 'payload')
    await extractBrowser(archive, payload, signal)
    signal.throwIfAborted()
    await writeFile(join(payload, '.verified'), asset.sha256, {flag: 'wx', mode: 0o600})
    if (!installed(payload, asset)) throw Error('浏览器组件缺少可执行文件。')
    try {
      await rename(payload, destination)
    } catch (error) {
      // Another Host may have won publication. Never merge files from two extractions.
      if (!installed(destination, asset)) throw error
    }
    return join(destination, asset.executable)
  } finally {
    await rm(stage, {recursive: true, force: true})
  }
}

const pending = new Map()

// Concurrent callers share the transfer. One cancelled request must not stop
// another session's download, and the final subscriber cancels the network I/O.
export async function preparePinnedBrowser(asset, parent, signal) {
  signal?.throwIfAborted()
  const key = join(parent, asset.sha256)
  const ready = installed(key, asset)
  if (ready) return ready
  let task = pending.get(key)
  if (!task) {
    const controller = new AbortController()
    const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)])
    task = {controller, promise: install(asset, parent, deadline), users: 0}
    pending.set(key, task)
  }
  task.users++
  let stop
  try {
    if (!signal) return await task.promise
    const cancelled = new Promise((_, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, {once: true})
    })
    return await Promise.race([task.promise, cancelled])
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
    if (--task.users === 0) {
      pending.delete(key)
      task.controller.abort()
    }
  }
}

export async function ensureMediaBrowser(options = {}) {
  options.signal?.throwIfAborted()
  const found = findMediaBrowser(options)
  if (found) return found
  const asset = assetFor(options.platform ?? process.platform, options.arch ?? process.arch)
  if (!asset) throw Error('未找到支持的浏览器，请安装 Edge 或 Chrome。')
  return preparePinnedBrowser(asset, cacheRoot(options.environment ?? process.env), options.signal)
}
