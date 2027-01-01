import { statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { componentSnapshotResult } from './typert-schemas.js'

// Only public build facts are stored here, never account configuration or user paths.
export const inventoryIdentity = z.object({
  release: componentSnapshotResult.schema.shape.release,
  versions: z.object({ electron: z.string(), python: z.string(), chromium: z.string(), remotion: z.string(), playwright: z.string() }).strict(),
}).strict()

function file(path) {
  if (!path) return false
  try { return statSync(path).isFile() }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}
const row = (id, category, version, ready, path, dependencies = [], consumers = [], details = {}) => ({
  id, category, version, status: ready ? 'ready' : 'missing', source: 'release-bundled', path, dependencies, consumers,
  metadata: Object.entries(details).map(([key, value]) => ({ key, value: String(value) })),
})

/** Inspect bundled resources without importing providers, spawning tools or preparing resources. */
export function productInventory({ identity, coreRoot, artifactRoot, browserRoot, officePython, nodeVersion, readiness }) {
  const { release, versions } = identity
  const python = file(officePython)
  const browserExecutable = {
    'linux-x64': 'chrome-linux64/chrome',
    'darwin-arm64': 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  }[release.platform] ?? 'chrome-win64/chrome.exe'
  // Mac 的浏览器在应用 Resources/media-browser，见 dsh-artifact-services 的 runtime.js。
  const browserFolder = release.platform === 'darwin-arm64' ? join(artifactRoot, '..', '..', '..', '..', '..', 'media-browser') : join(artifactRoot, 'media/browser')
  const source = readiness.browserSource
  const pending = source === 'network-managed'
  const browser = source ? !pending : file(join(browserFolder, browserExecutable))
  const chromium = row('chromium', 'capability', source === 'system' ? null : versions.chromium, browser,
    source && source !== 'release-bundled' ? null : 'media/browser', [], ['browser-automation', 'video-production'])
  if (source) chromium.source = source
  if (pending) chromium.status = 'not-initialized'
  // Linux 和 Mac 从源码编译 whisper-cli，Windows 用官方发布包的目录结构。
  const asr = file(join(artifactRoot, 'media/transcription', ['linux-x64', 'darwin-arm64'].includes(release.platform) ? 'bin/whisper-cli' : 'Release/whisper-cli.exe'))
    && file(join(artifactRoot, 'media/transcription/ggml-tiny-q5_1.bin'))
  return {
    release: { ...release, nodeVersion },
    components: [
      // The Host reports the locked shell version, without claiming to inspect the shell process.
      { ...row('electron', 'runtime', versions.electron, true, null, [], ['desktop-ui']), status: 'available' },
      row('dsh-core', 'platform', release.dshVersion, file(join(coreRoot, 'package.json')), null, ['nodejs'], ['agent-loop'], { commit: release.dshCommit }),
      row('nodejs', 'runtime', nodeVersion, true, null, [], ['dsh-core', 'video-production']),
      row('python', 'runtime', versions.python, python, null, [], ['office-suite']),
      row('office-suite', 'capability', readiness.office?.version ?? null, python && readiness.office !== null, null, ['python'], ['documents', 'pdfs', 'presentations', 'spreadsheets']),
      chromium,
      row('browser-automation', 'capability', versions.playwright, (browser || pending) && file(join(browserRoot, 'node_modules/playwright-core/package.json')), null, ['nodejs', 'chromium'], ['browser-plugin', 'browser-skill', 'web-search']),
      row('video-production', 'capability', versions.remotion, readiness.mediaAvailable, null, ['nodejs', 'chromium'], ['video-creation']),
      row('local-asr', 'capability', 'whisper-tiny-q5_1', asr, 'media/transcription', [], ['audio-transcription']),
      { ...row('system-tts', 'capability', null, true, null, [], ['audio-creation']), status: 'available', source: 'system' },
    ],
  }
}
