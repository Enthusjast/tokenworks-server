import {randomUUID} from 'node:crypto'
import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'
import {dshHomePath} from '@deepseek-ai/dsh-home-paths'

async function renameAtomic(source, target) {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(source, target)
      return
    } catch (error) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error
      await new Promise(resolve => setTimeout(resolve, attempt * 15))
    }
  }
}

// Profile-owned, rather than browser-origin-owned: development ports and host
// restarts must not reset a user's explicit Studio choice.
export class StudioUIPreferences {
  #path
  #tail = Promise.resolve()
  constructor(path = dshHomePath('plugins', 'dsh-knowledge-studio', 'ui-preferences.json')) { this.#path = path }
  async read() {
    await this.#tail
    try {
      const value = JSON.parse(await readFile(this.#path, 'utf8'))
      return {open: value.open === true}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return {open: false}
    }
  }
  set(open) {
    if (typeof open !== 'boolean') throw new Error('Studio open preference must be boolean')
    const task = this.#tail.then(async () => {
      await mkdir(dirname(this.#path), {recursive: true})
      const temporary = `${this.#path}.${process.pid}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({version: 1, open}) + '\n', {mode: 0o600})
        await renameAtomic(temporary, this.#path)
      } catch (error) {
        await unlink(temporary).catch(() => {})
        throw error
      }
      return {open}
    })
    this.#tail = task.catch(() => {})
    return task
  }
}
