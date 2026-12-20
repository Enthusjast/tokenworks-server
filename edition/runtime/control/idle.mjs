// 闲置回收（Phase 9 / D）：把长时间没人用的实例停掉，把机器让给还在用的人。
//
// 不变量：
// 1. 只有 running 的实例会被回收；状态不明（读不到活动痕迹）的实例不动——宁可多跑一会儿，
//    也不能把正在用的实例停掉；
// 2. 先让调度器停成功，再改注册表：停不掉的实例状态保持原样，留在 failed 列表里给上层看；
// 3. 每次回收都写审计（control.idle-reclaimed）。
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { failure } from '../cli/lib/errors.mjs'

/** 相对状态目录的活动痕迹：日志、API 审计、run 目录、连接器设备表。 */
const ACTIVITY = Object.freeze(['runtime.log', path.join('api', 'audit.jsonl'), path.join('api', 'runs'), 'connector-devices.json'])

/**
 * @param {ReturnType<import('./layout.mjs').resolveControl>} control
 * @param {object} options
 * @param {{list: () => object[], update: (id: string, patch: object) => object}} options.registry
 * @param {{stop: (instance: object) => {ok: boolean, detail?: string}}} options.scheduler
 * @param {{write: (event: string, fields?: object) => Promise<void>}} options.audit
 * @param {() => number} [options.now]
 * @param {(file: string) => Promise<{mtimeMs?: number, mtime?: Date}>} [options.statImpl]
 */
export function createIdle(control, { registry, scheduler, audit, now = () => Date.now(), statImpl = stat } = {}) {
  /**
   * 活动痕迹的三个可能落点：控制面只给了 XDG_STATE_HOME（`<实例目录>/state`），CLI 自己还会再拼
   * `tokenworks-runtime[/<实例 id>]`（paths.mjs）。三种都看一遍——少看一种就会把在跑的实例当成闲置。
   */
  function roots(instance) {
    const target = control.instance(instance.id)
    const runtime = path.join(target.stateHome, 'tokenworks-runtime')
    return [target.stateHome, runtime, path.join(runtime, target.id)]
  }

  async function lastActive(instance) {
    let newest = null
    for (const root of roots(instance)) {
      for (const relative of ACTIVITY) {
        let mtime
        try {
          const info = await statImpl(path.join(root, relative))
          mtime = typeof info?.mtimeMs === 'number' ? info.mtimeMs : info?.mtime?.getTime?.()
        } catch { continue } // 读不到 = 没有这份痕迹
        if (typeof mtime !== 'number' || !Number.isFinite(mtime)) continue
        if (newest === null || mtime > newest) newest = mtime
      }
    }
    return newest
  }

  async function reclaim({ idleSeconds } = {}) {
    if (typeof idleSeconds !== 'number' || !Number.isFinite(idleSeconds) || idleSeconds <= 0) {
      throw failure('invalid-idle-seconds', `闲置秒数不合法：${JSON.stringify(idleSeconds ?? null)}`)
    }
    const at = now()
    const stopped = []
    const failed = []
    let checked = 0
    for (const instance of registry.list()) {
      if (instance.state !== 'running') continue
      checked += 1
      const last = await lastActive(instance)
      if (last === null || at - last <= idleSeconds * 1000) continue
      try {
        const result = scheduler.stop(instance)
        if (result?.ok !== true) {
          failed.push({ id: instance.id, detail: typeof result?.detail === 'string' ? result.detail : '停止失败' })
          continue
        }
        registry.update(instance.id, { state: 'stopping' })
        registry.update(instance.id, { state: 'stopped', lastActiveAt: last })
      } catch (error) {
        // 别人刚好也在动这个实例（例如已经停了）：记下来，不让一次回收整体失败。
        failed.push({ id: instance.id, detail: error?.message ?? String(error) })
        continue
      }
      stopped.push(instance.id)
      if (typeof audit?.write === 'function') {
        await audit.write('control.idle-reclaimed', { instanceId: instance.id, idleSeconds, lastActiveAt: last })
      }
    }
    return { checked, stopped, failed }
  }

  return { lastActive, reclaim }
}
