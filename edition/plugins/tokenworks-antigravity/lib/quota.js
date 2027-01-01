// 通过官方 `agy usage --json` 只读查询额度：0 model turn，不新建会话。
// 读取失败时明确返回 { status: 'unavailable', groups: [] }，绝不回显旧值。
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_BASE, childEnvironment, workPrefix } from './acp.js'

const GRACE_MS = 2_000
const MAX_OUTPUT_BYTES = 512 * 1024

/** 解析 `agy usage --json` 的输出，仅保留公开的分组与桶字段。 */
export function parseUsageJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  let parsed
  try { parsed = JSON.parse(text) } catch { return null }
  if (parsed?.status !== 'SUCCESS' || !Array.isArray(parsed?.command?.data?.groups)) return null
  const groups = parsed.command.data.groups
    .filter(g => typeof g?.name === 'string' && g.name && Array.isArray(g?.buckets))
    .map(g => ({
      name: g.name,
      buckets: g.buckets
        .filter(b => typeof b?.id === 'string' && typeof b?.window === 'string' && Number.isFinite(b?.remaining_fraction))
        .map(b => ({
          id: b.id,
          name: typeof b.name === 'string' ? b.name : b.id,
          window: b.window,
          remainingFraction: Math.min(1, Math.max(0, b.remaining_fraction)),
          resetTime: typeof b.reset_time === 'string' ? b.reset_time : null,
        })),
    }))
    .filter(g => g.buckets.length > 0)
  return groups.length > 0 ? { status: 'ok', groups } : null
}

function formatResetShort(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const min = String(date.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${min}`
}

function friendlyWindow(win) {
  if (/^5h$/i.test(win)) return '5h'
  if (/^weekly$/i.test(win)) return '每周'
  if (/^daily$/i.test(win)) return '每日'
  return win
}

/** 判断指定模型对应分组是否已达 0% 剩余（任意周期桶归零即不可用）。 */
export function isModelQuotaExhausted(quota, modelId) {
  if (!quota || quota.status !== 'ok' || !Array.isArray(quota.groups) || quota.groups.length === 0) return false
  const id = String(modelId ?? '').toLowerCase()
  const matched = quota.groups.filter(g => {
    const name = g.name.toLowerCase()
    if (id.includes('claude')) return name.includes('claude')
    if (id.includes('gemini') || id.includes('orchestrator')) return name.includes('gemini')
    return false
  })
  const targets = matched.length > 0 ? matched : quota.groups
  return targets.some(g => g.buckets.some(b => b.remainingFraction <= 0))
}

/** 参考 Qoder 在模型选择器中的分行展示：不带工程术语，动态展示各分组用量比例与重置时间。 */
export function formatQuotaNoteLines(quota) {
  if (!quota || quota.status !== 'ok' || !Array.isArray(quota.groups) || quota.groups.length === 0) {
    return ['Google Antigravity · 个人额度']
  }
  const lines = []
  for (const group of quota.groups) {
    const label = group.name.replace(/\s*Models$/i, '')
    const parts = group.buckets.map(b => {
      const left = Math.round(b.remainingFraction * 100)
      const used = Math.max(0, 100 - left)
      const reset = formatResetShort(b.resetTime)
      return `${friendlyWindow(b.window)} 已用 ${used}% · 剩余 ${left}%${reset ? `（${reset} 重置）` : ''}`
    })
    if (parts.length > 0) lines.push(`${label}：${parts.join('；')}`)
  }
  return lines.length > 0 ? lines : ['Google Antigravity · 个人额度']
}

/** 读取当前账号额度；任何异常或超时都返回 unavailable（产品侧显示「暂时读不到」）。 */
export async function readQuota({ subprocess, cliPath, root, timeoutMs = 15_000, signal }) {
  if (signal?.aborted || !cliPath) return { status: 'unavailable', groups: [] }
  const work = await mkdtemp(join(WORK_BASE, workPrefix(root)))
  const cwd = join(work, 'cwd')
  const temp = join(work, 'tmp')
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => stop.abort(), timeoutMs)

  let child
  try {
    await mkdir(cwd, { recursive: true, mode: 0o700 })
    await mkdir(temp, { recursive: true, mode: 0o700 })
    child = subprocess.spawn({
      argv: [cliPath, 'usage', '--json'],
      cwd,
      graceMs: GRACE_MS,
      signal: stop.signal,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 1024 } },
      env: childEnvironment(temp),
    })

    const chunks = []
    let bytes = 0
    const reading = new Promise(resolve => {
      child.stdout.on('data', chunk => {
        bytes += chunk.length
        if (bytes <= MAX_OUTPUT_BYTES) chunks.push(chunk)
        else stop.abort()
      })
      child.stdout.once('end', resolve)
      child.stdout.once('close', resolve)
      child.stdout.once('error', resolve)
    })

    const exit = await child.done
    await reading
    if (exit.exitCode !== 0 || stop.signal.aborted) return { status: 'unavailable', groups: [] }
    return parseUsageJson(Buffer.concat(chunks).toString('utf8')) ?? { status: 'unavailable', groups: [] }
  } catch {
    return { status: 'unavailable', groups: [] }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    if (child) {
      child.terminate()
      await child.waitForExit(AbortSignal.timeout(GRACE_MS * 2)).catch(() => false)
    }
    await rm(work, { recursive: true, force: true, maxRetries: 10 }).catch(() => {})
  }
}
