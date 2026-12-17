// Product generators publish through the native, durable deliverable event.
// File cards, session replay, preview and native-open policy remain upstream.
import { normalizeArtifactRelativePath } from './core.js'
import { FsError } from '@deepseek-ai/dsh-fs'

export const name = 'product-native-deliverables'
export const inject = ['tools', 'fs', 'agents']
const producers = new Set(['image_generate', 'image_edit', 'ecnu_image_generate', 'ecnu_tts_generate',
  'speech_synthesize', 'media_render', 'video_project', 'office_document', 'office_spreadsheet', 'office_presentation', 'office_pdf'])

function outputPath(exec, result) {
  if (result.isError || !producers.has(exec.name) || typeof result.value?.relativePath !== 'string') return undefined
  try { return normalizeArtifactRelativePath(result.value.relativePath) } catch { return undefined }
}

export function apply(ctx) {
  const prepared = new WeakMap(), children = new Map()
  ctx.effect(() => () => children.clear())
  // Validation must finish before the final synchronous result notification;
  // an asynchronous tools/result listener could append after the turn closes.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind === 'block') return decision
    const accepted = 'value' in decision ? { ...result, value: decision.value } : result
    const path = outputPath(exec, accepted), session = exec.agent?.session
    if (!path || !session?.header.cwd || exec.signal.aborted) return decision
    const boundary = ctx.agents.turnBoundaryOf(session)
    if (boundary.openTurnStartSeq === null) return decision
    try {
      const fs = exec.agent.ctx.get('fs')
      // Product generators return paths relative to the original project,
      // even when the agent changes its working directory during the turn.
      const cwd = session.header.cwd
      const options = { cwd, signal: exec.signal }
      const root = await fs.resolve('.', options), target = await fs.resolve(path, options)
      const entry = await fs.lstat(path, { cwd }, exec.signal)
      if (entry?.type !== 'file' || !fs.contains(root, target)) return decision
      const stat = await fs.stat(target, exec.signal)
      if (stat?.type !== 'file' || Number(stat.size) <= 0 || exec.signal.aborted) return decision
      prepared.set(exec, { session, turn: boundary.lastTurn, path, target: fs.processPath(target) })
    } catch (error) {
      // File access can be revoked after generation. Preserve the tool outcome;
      // do not create an unusable or unauthorized delivery card. Unexpected
      // implementation errors remain failures in the official tool pipeline.
      if (!(error instanceof FsError) && !exec.signal.aborted) throw error
    }
    return decision
  })
  ctx.on('tools/result', (exec, result) => {
    const own = prepared.get(exec), nested = children.get(exec.token) ?? []
    prepared.delete(exec); children.delete(exec.token)
    if (result.isError || exec.signal.aborted) return
    const session = exec.agent?.session
    if (!session) return
    const records = [...nested, ...own && own.path === outputPath(exec, result) ? [own] : []]
    const boundary = ctx.agents.turnBoundaryOf(session)
    if (boundary.openTurnStartSeq === null) return
    const valid = records.filter(row => row.session === session && row.turn === boundary.lastTurn)
    if (!valid.length) return
    if (exec.parent !== undefined) {
      // PTC children commit only after the outer transport succeeds. A failed
      // or cancelled run_code discards all its pending generated deliveries.
      // DSH 0.3 passes the enclosing call as { token, host } (ToolCallParent, upgrade guide
      // tool-call-parent); key by its token. 0.2.2-rc.5's bare token is no longer accepted.
      const parentToken = exec.parent?.token
      if (parentToken === undefined) return
      const collected = children.get(parentToken) ?? []
      for (const row of valid) {
        if (collected.length === 64) break
        if (!collected.some(item => item.target === row.target)) collected.push(row)
      }
      children.set(parentToken, collected)
      return
    }
    const paths = [...new Set(valid.map(row => row.target))].slice(0, 64)
    session.append('deliverables/presented', { turn: boundary.lastTurn, callId: exec.callId, files: paths.map(path => ({ path })) })
  })
}
