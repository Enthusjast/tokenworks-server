// Synthetic content; real bundled Chromium, FFmpeg, speech and media files.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
if (process.argv[3]) {
  const require = createRequire(resolve(process.argv[3], 'apps/desktop/package.json'))
  execFileSync(require('electron'), [fileURLToPath(import.meta.url), process.argv[2]], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true, timeout: 120000,
  })
  process.exit(0)
}
const root = resolve(process.argv[2], 'node_modules/@eduwork/dsh-artifact-services')
const load = name => import(pathToFileURL(join(root, 'lib', name + '.js')))
const { inspectMediaRuntime } = await load('runtime')
assert.deepEqual(await inspectMediaRuntime(), { available: true })
const { renderMedia } = await load('media')
const { createSystemSpeechProvider, waveDuration } = await load('speech')
const directory = await mkdtemp(join(tmpdir(), 'tokenworks-media-'))
try {
  const { runVideoCommand } = await load('video-runner')
  const project = await runVideoCommand('init', { 'project-root': directory, name: 'editable-probe' })
  assert.equal(project.ok, true)
  assert.equal(JSON.parse(await readFile(project.plan, 'utf8')).version, 2)
  const video = await renderMedia({ id: 'silent', kind: 'video', title: 'Migration check',
    segments: [{ heading: 'Synthetic source', bullets: ['TokenWorks local media'], narration: '' }],
    options: { narration: 'off', subtitles: 'off', sceneSeconds: 3 } }, directory)
  assert.equal((await readFile(video.path)).subarray(4, 8).toString(), 'ftyp')
  const speech = createSystemSpeechProvider()
  const { createWhisperCppTranscriptionProvider } = await load('transcription-whisper')
  const transcription = createWhisperCppTranscriptionProvider()
  if (process.platform === 'linux') {
    // 产品在 Linux 上没有本地语音合成（speech.js 只接 Windows 的 SAPI 和 macOS 的 say），界面应当报不可用；
    // 没有合成出的语音可识别，Whisper 只核对随包的二进制和模型能用。Windows 与 macOS 仍走下面完整的合成加识别。
    await assert.rejects(speech.voices(), /未配置本地语音提供方/)
    assert.equal(await transcription.available(), true)
    console.log('Bundled media runtime (Linux): editable video project and real 3-second MP4 passed; system speech reported unavailable as designed; bundled Whisper available.')
  } else {
    const voices = await speech.voices()
    assert.ok(voices.length, 'No local speech voice available')
    const audio = await speech.synthesize({ text: 'This is a test of local speech recognition.', voice: (voices.find(voice => voice.language === 'en-US') ?? voices[0]).id,
      speed: 1, directory, name: 'speech', format: 'wav' })
    assert.ok(waveDuration(await readFile(audio.path)) > 0)
    assert.equal(await transcription.available(), true)
    const recognized = await transcription.transcribe({ inputPath: audio.path, directory, language: 'en' })
    assert.match(recognized.text, /test|speech/i)
    assert.ok(recognized.segments.length > 0)
    console.log(`Bundled media runtime: editable video project, real 3-second MP4, local speech WAV and Whisper transcription passed: ${recognized.text}; synthetic content, no remote model or account used.`)
  }
} finally { await rm(directory, { recursive: true, force: true }) }
