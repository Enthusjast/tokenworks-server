// Pinned Chromium shared by media rendering and managed interactive browsing.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, stat, copyFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import extractZip from 'extract-zip'
import { getTranscriptionComponents } from '../../edition/plugins/dsh-knowledge-studio/packages/artifact-services/lib/transcription-components.js'

async function download(asset, cache, signal) {
  await mkdir(cache, { recursive: true })
  const archive = join(cache, asset.sha256)
  if (existsSync(archive)) {
    const cachedBytes = await readFile(archive)
    if (createHash('sha256').update(cachedBytes).digest('hex') !== asset.sha256) {
      throw Error('Studio resource SHA-256 mismatch')
    }
    return archive
  }
  const response = await fetch(asset.url, { signal })
  if (!response.ok) throw Object.assign(Error(`Studio resource download failed: ${response.status}`), { status: response.status })
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== asset.sha256) throw Error('Studio resource SHA-256 mismatch')
  const temp = `${archive}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, bytes)
    await rename(temp, archive)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  return archive
}

export async function prepareMediaBrowser(destination, cache, signal) {
  const lock = JSON.parse(await readFile(new URL('../../edition/desktop/media-browser.lock.json', import.meta.url), 'utf8'))
  const asset = { 'win32-x64': lock, 'linux-x64': lock.linuxX64, 'darwin-arm64': lock.macArm64 }[`${process.platform}-${process.arch}`]
  if (!asset) throw Error('The campus media browser requires Windows x64, Linux x64 or macOS arm64')
  const archive = await download(asset, cache, signal)
  await extractZip(archive, { dir: destination })
  const executable = join(destination, asset.executable)
  if (!(await stat(executable)).isFile()) throw Error('Media browser executable missing')
  return executable
}

// Linux MR jobs get a fresh source snapshot. Reuse only the verified archive
// from the development runner, never an executable from another job.
export async function prepareProbeBrowser(cache, temp) {
  const directory = await mkdtemp(join(temp, 'probe-chrome-'))
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await prepareMediaBrowser(directory, cache, AbortSignal.timeout(12 * 60_000))
      } catch (error) {
        const network = error.name === 'TimeoutError' || error.status === 429 || error.status >= 500 ||
          ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(error.cause?.code)
        if (!network || attempt >= 2) throw error
        console.warn('浏览器组件下载中断，重试一次')
      }
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function prepareLocalTranscription(destination, cache) {
  const { engine, models } = getTranscriptionComponents()
  const binary = engine.binaries.find(asset => asset.platform === process.platform && asset.arch === process.arch)
  const model = models.find(asset => asset.id === 'whisper-tiny-q5_1')
  const modelURL = process.env.TOKENWORKS_HF_ENDPOINT
    ? new URL(new URL(model.url).pathname, process.env.TOKENWORKS_HF_ENDPOINT).href : model.url
  // whisper.cpp 没有 Linux 和 macOS 的官方二进制，用锁定源码编译。Mac 上推理用 CPU（调用时带 -ng），不编 Metal。
  const mac = process.platform === 'darwin' && process.arch === 'arm64'
  if ((process.platform === 'linux' && process.arch === 'x64') || mac) {
    const archive = await download(engine.linuxSource, cache)
    const options = ['-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DWHISPER_BUILD_TESTS=OFF',
      ...(mac ? ['-DGGML_METAL=OFF', '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0'] : [])]
    // 合并请求检查（设了 TOKENWORKS_CAMPUS_BUILD_CACHE，出包的作业不设）复用本机上次编好的 whisper-cli：
    // 键是源码包、编译参数、平台和 cmake 与编译器版本，任何一样变了就重新编（12-15 Linux 检查每次编约 1.5 分钟）。
    const built = process.env.TOKENWORKS_CAMPUS_BUILD_CACHE
      ? join(resolve(process.env.TOKENWORKS_CAMPUS_BUILD_CACHE), 'whisper', transcriptionBuildKey(engine.linuxSource.sha256, options)) : undefined
    await mkdir(join(destination, 'bin'), { recursive: true })
    if (built && existsSync(join(built, 'whisper-cli')) && existsSync(join(built, 'LICENSE'))) {
      console.log(`whisper-cli unchanged (${built.slice(-12)}): reusing the build from this machine`)
      await copyFile(join(built, 'whisper-cli'), join(destination, 'bin/whisper-cli'))
      await copyFile(join(built, 'LICENSE'), join(destination, 'LICENSE'))
    } else {
      const work = await mkdtemp(join(tmpdir(), 'tokenworks-whisper-'))
      try {
        const source = join(work, 'whisper.cpp-1.9.5')
        const buildDir = join(work, 'build')
        execFileSync('tar', ['-xzf', archive, '-C', work], { stdio: 'inherit' })
        execFileSync('cmake', ['-S', source, '-B', buildDir, ...options], { stdio: 'inherit' })
        execFileSync('cmake', ['--build', buildDir, '--target', 'whisper-cli', '-j2'], { stdio: 'inherit' })
        await copyFile(join(buildDir, 'bin/whisper-cli'), join(destination, 'bin/whisper-cli'))
        await copyFile(join(source, 'LICENSE'), join(destination, 'LICENSE'))
        if (built) await storeTranscriptionBuild(built, join(buildDir, 'bin/whisper-cli'), join(source, 'LICENSE'))
      } finally {
        await rm(work, { recursive: true, force: true }).catch(() => {})
      }
    }
  } else {
    if (!binary) throw Error('No qualified local transcription engine for this platform')
    await extractZip(await download(binary, cache), { dir: destination })
  }
  await copyFile(await download({ ...model, url: modelURL }, cache), join(destination, model.filename))
  if (!(await stat(join(destination, process.platform === 'win32' ? 'Release/whisper-cli.exe' : 'bin/whisper-cli'))).isFile()) throw Error('Transcription executable missing')
}

function toolVersion(command) {
  try { return execFileSync(command, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0] } catch { return 'missing' }
}

export function transcriptionBuildKey(sourceSha256, options) {
  return createHash('sha256').update(JSON.stringify({ source: sourceSha256, options, platform: process.platform, arch: process.arch,
    cmake: toolVersion('cmake'), cc: toolVersion(process.env.CC || 'cc'), cxx: toolVersion(process.env.CXX || 'c++') })).digest('hex')
}

// 先放进同级的临时目录再整体改名，另一个作业读到的要么是完整的一份，要么没有。
async function storeTranscriptionBuild(target, binary, license) {
  const staging = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await mkdir(staging, { recursive: true })
    await copyFile(binary, join(staging, 'whisper-cli'))
    await copyFile(license, join(staging, 'LICENSE'))
    await rename(staging, target)
  } catch (error) {
    // 已经有一份（并发的作业先存了）或存不下都不影响这次构建。
    if (error?.code !== 'ENOTEMPTY' && error?.code !== 'EEXIST') console.warn(`whisper-cli build not cached: ${error?.message ?? error}`)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
