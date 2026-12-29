// 一次性模式：qodercn -p。每次调用启动一个进程，任务走标准输入，不出现在进程列表里。
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { QoderError, errorFromCode } from './runner.js'
import { removeTraces } from './traces.js'

// 用 /tmp 而不是系统临时目录：Qoder 会在临时目录里建 socket，macOS 的路径太长会超过 104 字节上限。
// Windows 没有 /tmp，也没有这个上限，用当前用户自己的临时目录。
export const WORK_BASE = process.platform === 'win32' ? tmpdir() : '/tmp'
/** 每个 Qoder 目录用自己的前缀，清理时不会碰到另一个配置档正在运行的调用。 */
export const workPrefix = configDir => `tokenworks-qoder-${createHash('sha256').update(configDir).digest('hex').slice(0, 8)}-`
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const GRACE_MS = 2_000
// 收到最终结果后，进程还不退出就结束它。
const LINGER_MS = 3_000

// CLI 1.2.6 收到 --tools "" 后仍保留这四个自带工具，要逐个拒绝。以后的版本再多出别的，启动时的隔离检查会停止调用。
export const LEFTOVER_TOOLS = Object.freeze(['ImageUnderstand', 'mcp_call', 'mcp_get', 'mcp_list'])

export const ARGS = Object.freeze([
  '--tools', '',
  '--disallowed-tools', LEFTOVER_TOOLS.join(','),
  '--strict-mcp-config',
  '--setting-sources', '',
  '--permission-mode', 'dont_ask',
  '--max-turns', '1',
  '--no-session-persistence',
  '--output-format', 'stream-json',
  '-p',
])

/** 清掉用户环境里所有 QODER* 变量（令牌、服务账号、权限模式、附加提示等），只指定独立目录。undefined 表示删除。 */
export function childEnvironment(configDir, parent = process.env) {
  const env = { QODERCN_PERSONAL_ACCESS_TOKEN: undefined, QODERCN_SERVICE_ACCOUNT_KEY: undefined }
  for (const key of Object.keys(parent)) if (/^QODER/i.test(key)) env[key] = undefined
  env.QODERCN_CONFIG_DIR = configDir
  return env
}

const nonEmpty = value => Array.isArray(value) && value.length > 0

export function createOneShotRunner({ subprocess, cliPath, configDir, timeoutMs }) {
  return {
    async run(task, { signal, onProgress = () => {} }) {
      if (signal.aborted) throw new QoderError('cancelled')
      // work/cwd 是空的工作目录；work/tmp 收 Qoder 的临时文件。两者随调用一起删除。
      const work = await mkdtemp(join(WORK_BASE, workPrefix(configDir)))
      const cwd = join(work, 'cwd'), temp = join(work, 'tmp')
      const stop = new AbortController()
      let cause // 由我们主动结束进程的原因，先到先得
      const end = code => { cause ??= code; stop.abort() }
      const onAbort = () => end('cancelled')
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
      const timer = setTimeout(() => end('timed_out'), timeoutMs)
      let linger, result
      try {
        await mkdir(cwd)
        await mkdir(temp)
        if (cause) throw new QoderError(cause)
        onProgress('starting')
        let child
        try {
          child = subprocess.spawn({
            argv: [cliPath, ...ARGS],
            cwd,
            stdio: { stdin: { data: task }, stdout: 'pipe', stderr: { maxBytes: 1024 } },
            graceMs: GRACE_MS,
            signal: stop.signal,
            env: { ...childEnvironment(configDir), TMPDIR: temp, TMP: temp, TEMP: temp },
          })
        } catch { throw new QoderError(cause ?? 'not_installed') }

        const onMessage = message => {
          if (message?.type === 'system' && message.subtype === 'init') {
            if (nonEmpty(message.tools) || nonEmpty(message.mcp_servers) || /bypass|yolo/i.test(String(message.permissionMode))) return end('not_isolated')
            onProgress('working')
          } else if (message?.type === 'assistant') {
            const content = message.message?.content
            if (Array.isArray(content) && content.some(block => block?.type === 'tool_use')) return end('not_isolated')
            onProgress('answering')
          } else if (message?.type === 'result') {
            result ??= message
            linger ??= setTimeout(() => stop.abort(), LINGER_MS)
          }
        }
        const reading = readLines(child.stdout, onMessage, () => end('too_large'))
        let exit
        try { exit = await child.done } catch { throw new QoderError(cause ?? 'not_installed') } finally {
          await reading
          // 等整个进程范围清空，免得残留的子进程继续运行。
          child.terminate()
          await child.waitForExit(AbortSignal.timeout(GRACE_MS * 3)).catch(() => false)
        }

        if (cause === 'cancelled' || cause === 'not_isolated' || cause === 'too_large') throw new QoderError(cause)
        if (result) {
          if (result.subtype === 'success' && !result.is_error && typeof result.result === 'string' && result.result.trim()) {
            return { answer: result.result }
          }
          throw errorFromCode(result.error_code)
        }
        if (cause) throw new QoderError(cause)
        // 41：认证失败。127：官方分发脚本找不到 CLI。
        // CLI 1.2.6 没有登录时以 1 退出，只在 stderr 写固定的一句话。只比对这一句，stderr 不记录也不外传。
        const signedOut = /Not logged in/.test(child.collected?.stderr?.readFrom(0).text ?? '')
        if (exit.exitCode === 41 || signedOut) throw new QoderError('not_signed_in')
        if (exit.exitCode === 127) throw new QoderError('not_installed')
        throw new QoderError('failed', exit.exitCode === null ? undefined : `exit code ${exit.exitCode}`)
      } finally {
        clearTimeout(timer)
        clearTimeout(linger)
        signal.removeEventListener('abort', onAbort)
        await removeTraces(configDir, work)
        // Windows 上刚退出的程序文件可能还被杀毒软件占用。多试几次；仍删不掉也不丢掉回答，/qoder off 会再清理。
        await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
      }
    },
  }
}

function readLines(stream, onMessage, onOverflow) {
  return new Promise(resolve => {
    const decoder = new StringDecoder('utf8')
    let buffer = '', bytes = 0, open = true
    const line = text => {
      if (!text.trim()) return
      let message
      try { message = JSON.parse(text) } catch { return } // 非 JSON 行忽略，也不记录
      onMessage(message)
    }
    stream.on('data', chunk => {
      if (!open) return
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) { open = false; buffer = ''; onOverflow(); return }
      buffer += decoder.write(chunk)
      const lines = buffer.split('\n')
      buffer = lines.pop()
      lines.forEach(line)
    })
    const finish = () => { if (open) { open = false; line(buffer + decoder.end()) } resolve() }
    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', finish)
  })
}
