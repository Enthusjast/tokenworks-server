// 测试用 subprocess 适配器，模拟底座 ctx.subprocess.spawn 接口。
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const FAKE_ACP = fileURLToPath(new URL('./fake-acp.mjs', import.meta.url))

export function createTestSubprocess({ extraEnv = {} } = {}) {
  return {
    spawn({ argv, cwd, env, signal, stdio }) {
      const mergedEnv = { ...process.env, ...extraEnv }
      for (const [k, v] of Object.entries(env ?? {})) {
        if (v === undefined) delete mergedEnv[k]
        else mergedEnv[k] = v
      }
      const child = spawn(process.execPath, argv, {
        cwd,
        env: mergedEnv,
        stdio: [
          stdio?.stdin === 'ignore' ? 'ignore' : 'pipe',
          'pipe',
          'pipe',
        ],
      })
      let stderrText = ''
      child.stderr?.on('data', chunk => {
        if (stderrText.length < 1024) stderrText += String(chunk)
      })
      const done = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (exitCode, sig) => resolve({ exitCode, signal: sig }))
      })
      const onAbort = () => { try { child.kill('SIGTERM') } catch {} }
      signal?.addEventListener('abort', onAbort, { once: true })
      done.finally(() => signal?.removeEventListener('abort', onAbort))

      return {
        stdin: child.stdin,
        stdout: child.stdout,
        done,
        collected: { stderr: { readFrom: () => ({ text: stderrText }) } },
        terminate() { try { child.kill('SIGTERM') } catch {} },
        async waitForExit(waitSignal) {
          return Promise.race([
            done.then(() => true),
            new Promise(resolve => waitSignal?.addEventListener('abort', () => resolve(false), { once: true })),
          ])
        },
      }
    },
  }
}
