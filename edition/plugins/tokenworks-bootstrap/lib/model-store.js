import { readFileSync } from 'node:fs'
import { writeFileAtomicSync } from './atomic-write.mjs'
import { validateOverrides, ModelPreferenceError } from './model-preferences.js'
export function modelPreferenceStore(file) {
  let previousBytes
  const currentBytes = () => { try { return readFileSync(file, 'utf8') } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
  return {
    load() {
      try { previousBytes = currentBytes(); return previousBytes === null ? {} : validateOverrides(JSON.parse(previousBytes)) }
      catch (error) { if (error.code === 'ENOENT') return {}; throw new ModelPreferenceError('本机模型配置读取失败，请检查 tokenworks-models.json / Cannot read local model preferences') }
    },
    save(contextOverrides) {
      if (previousBytes !== undefined && currentBytes() !== previousBytes) throw new ModelPreferenceError('本机模型配置已被外部修改，请重启后再调整 / Local configuration changed; restart before editing')
      const value = { schemaVersion: 1, contextOverrides }
      validateOverrides(value)
      // 原子写在 edition/shared/atomic-write.mjs：临时文件 0o600、fsync、改名，失败时删临时文件并抛出（setContext 据此回滚）。
      const bytes = JSON.stringify(value, null, 2) + '\n'
      writeFileAtomicSync(file, bytes)
      previousBytes = bytes
    },
  }
}
