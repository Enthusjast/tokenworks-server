// 模型吐出的工具调用参数不是完整 JSON（多半是 write 写长内容时）：重试一次。DSH 0.2.2 报 MALFORMED_RESPONSE，
// 0.3 起报 INVALID_TOOL_ARGUMENTS。学校路由的重试码里加了这两个（provider-config.js），但上游重试次数各错误码共用（默认 5 次），
// 这类失败每次都要等模型把长参数重新生成一遍，所以同一步里只放行一次，再坏就照常报错。

export const MALFORMED_CODE = 'MALFORMED_RESPONSE'
export const INVALID_TOOL_ARGUMENTS_CODE = 'INVALID_TOOL_ARGUMENTS'
const ONCE_PER_STEP = new Set([MALFORMED_CODE, INVALID_TOOL_ARGUMENTS_CODE])

/**
 * agent/request-error 的监听：同一会话同一步里第二次出现参数不完整的失败时不再交给重试插件。
 * @returns {(payload: { agent: { session: object }, turn: number, step: number, failure: { code: string } }, next: () => Promise<unknown>) => Promise<unknown>}
 */
export function malformedRetryOnce() {
  const seen = new WeakMap()
  return (payload, next) => {
    if (!ONCE_PER_STEP.has(payload?.failure?.code)) return next()
    const session = payload.agent?.session
    if (!session) return next()
    const key = `${payload.turn}:${payload.step}`
    let steps = seen.get(session)
    if (!steps) seen.set(session, steps = new Set())
    // 返回 undefined 即这次失败不再重试（runtime-types.ts 'agent/request-error' 的约定）。
    if (steps.has(key)) return Promise.resolve(undefined)
    steps.add(key)
    return next()
  }
}
