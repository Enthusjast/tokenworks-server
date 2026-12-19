// Host 连接的会话保持（Runtime API 的门面）：调用方只看到「端点名 + 具名参数」，
// 看不到进程 token、cookie 与传输细节；传输层失效（cookie 过期、Host 重启）在这里重开一次会话再试一次。
//
// 不变量：
// 1. 只有传输层错误码才重试，业务错误（session/not-found、gateway/bad-request 之类）原样抛出，
//    否则「重试一次」会把一次性的业务失败变成两次副作用。
// 2. 每个调用最多重试一次：第二次还失败就原样抛出，由上层决定怎么收尾（运行失败、标成 host-unreachable）。
// 3. 并发调用共用同一次换 cookie，不重复打 /connect。
import { call, openSession } from '../host-client.mjs'

/** 值得重开会话的传输层错误码：会话失效或连接断掉，不是业务失败。 */
const RETRYABLE_CODES = new Set(['rpc-transport', 'connect-refused', 'no-token'])

/**
 * @param {{baseURL: string, token: string, ca?: string|string[], openSessionImpl?: typeof openSession, callImpl?: typeof call}} options
 * @returns {{call(endpoint: string, args?: object, options?: {timeoutMs?: number}): Promise<any>, refresh(): Promise<any>, session(): any}}
 */
export function createHostBridge({ baseURL, token, ca, openSessionImpl = openSession, callImpl = call }) {
  let current = null
  let opening = null

  // 换 cookie：同一时刻只发一个 /connect，后来者共用这个 Promise。
  const open = () => {
    if (opening === null) {
      opening = Promise.resolve()
        .then(() => openSessionImpl({ baseURL, token, ca }))
        .then(session => { current = session; return session })
        .finally(() => { opening = null })
    }
    return opening
  }

  const ensure = () => (current === null ? open() : Promise.resolve(current))

  const invoke = async (endpoint, args, options) => callImpl(await ensure(), endpoint, args, options)

  return {
    async call(endpoint, args = {}, { timeoutMs } = {}) {
      const options = timeoutMs === undefined ? {} : { timeoutMs }
      try {
        return await invoke(endpoint, args, options)
      } catch (error) {
        if (!RETRYABLE_CODES.has(error?.code)) throw error
      }
      // 会话可能已经失效：丢掉旧 cookie 重开一次，只再试这一次。
      await this.refresh()
      return invoke(endpoint, args, options)
    },

    async refresh() {
      current = null
      return open()
    },

    session() {
      return current
    },
  }
}
