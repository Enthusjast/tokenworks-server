import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The Windows native package links node.exe; Electron cannot load it in-process.
// One connection and its transactions stay in one bundled Node child per store.
export class LadybugConnection {
  #child
  #ready
  #exited
  #pending = new Map()
  #sequence = 0
  #failure

  constructor(databasePath) {
    const executable = process.env.DSH_OFFICE_NODE ?? (process.versions.electron ? undefined : process.execPath)
    if (!executable) throw new Error('Knowledge Studio requires the bundled standalone DSH_OFFICE_NODE')
    const worker = fileURLToPath(new URL('./ladybug-worker.js', import.meta.url)).replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
    this.#child = fork(worker, [databasePath], {
      execPath: executable, execArgv: [], windowsHide: true, serialization: 'json',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'HOME']
        .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
    })
    let ready, failed
    this.#ready = new Promise((resolve, reject) => { ready = resolve; failed = reject })
    const fail = error => {
      this.#failure = error
      failed(error)
      for (const pending of this.#pending.values()) pending.reject(error)
      this.#pending.clear()
    }
    this.#child.on('message', message => {
      if (message?.ready === true) { ready(); return }
      const pending = this.#pending.get(message?.id)
      if (!pending || !['result', 'error'].includes(message.type)) {
        fail(new Error('Invalid response from the knowledge database worker'))
        this.#child.kill()
        return
      }
      this.#pending.delete(message.id)
      if (message.type === 'error') pending.reject(new Error(message.message))
      else pending.resolve(message.rows)
    })
    this.#exited = new Promise(resolve => {
      this.#child.on('error', error => {
        fail(error)
        if (this.#child.pid === undefined) resolve()
        else this.#child.kill()
      })
      this.#child.once('exit', (code, signal) => {
        fail(new Error(`Knowledge database worker exited (${code ?? signal})`))
        resolve()
      })
    })
  }

  async #request(operation, statement, params) {
    await this.#ready
    if (this.#failure) throw this.#failure
    const id = ++this.#sequence
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      this.#child.send({ id, operation, statement, params }, error => {
        if (error) { this.#pending.delete(id); reject(error) }
      })
    })
  }

  rows(statement, params) { return this.#request('query', statement, params) }

  async close() {
    try { await this.#request('close') }
    finally { if (this.#child.connected) this.#child.disconnect(); await this.#exited }
  }
}
