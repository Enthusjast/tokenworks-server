// 旧版里用户自己加的技能（<旧数据目录>/skills）不随会话导入。这里逐个交给技能管理插件的 importDirectory，
// 与用户在「技能」页导入文件夹走同一套校验（名称、大小、文件数、不跟随链接）。新版已有同名技能的不覆盖。
// 旧数据只读不改；每个数据目录只做一次，出现读写失败的最多再试两次。
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const MARKER = '.tokenworks-skill-migration.json'
const MAX_ATTEMPTS = 3

async function readState(path) {
  try {
    const row = JSON.parse(await readFile(path, 'utf8'))
    if (row?.schemaVersion !== 1) throw Error('unexpected')
    return { attempts: Number.isInteger(row.attempts) ? row.attempts : 0, done: row.done === true }
  } catch { return { attempts: 0, done: false } }
}

/**
 * 把旧版的个人技能导入新数据目录。
 * @param {{home:string, findSource:() => Promise<string|null>, importDirectory:(path:string) => Promise<unknown>, log?:(message:string) => void}} options
 *   importDirectory 为技能管理插件的同名方法；拒绝时 error.code 为 skill_exists 表示新版已有同名技能。
 * @returns {Promise<{imported:number, present:number, skipped:number, failed:number}|null>} 没有做（已做过、没有旧数据）时为 null。
 */
export async function migrateLegacySkills({ home, findSource, importDirectory, log = () => {} }) {
  const marker = join(home, MARKER), state = await readState(marker)
  if (state.done) return null
  const source = await findSource()
  if (!source) return null
  const root = join(source, 'skills'), result = { imported: 0, present: 0, skipped: 0, failed: 0 }
  let entries = []
  try {
    const info = await lstat(root)
    if (info.isDirectory() && !info.isSymbolicLink()) entries = await readdir(root, { withFileTypes: true })
  } catch (error) { if (error?.code !== 'ENOENT') result.failed++ }
  const scratch = join(home, `.skill-migration-${randomUUID()}`)
  try {
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue
      let path
      if (entry.isDirectory()) path = join(root, entry.name)
      else if (entry.isFile() && entry.name.endsWith('.md') && entry.name.length > 3) {
        // 旧版也认放在 skills 下的单个 .md；导入接口只收文件夹，先放进临时文件夹。
        path = join(scratch, entry.name.slice(0, -3))
        try { await mkdir(path, { recursive: true }); await copyFile(join(root, entry.name), join(path, 'SKILL.md')) }
        catch { result.failed++; continue }
      } else continue
      try { await importDirectory(path); result.imported++ }
      catch (error) {
        if (error?.code === 'skill_exists') result.present++
        // 技能管理插件的其他拒绝（格式不对、过大、含链接）不会自己变好，不再重试；读不了文件、新目录不可用的下次再试。
        else if (error?.name === 'SkillStoreError' && !/_unreadable$|^skill_home_unavailable$/.test(error.code ?? '')) result.skipped++
        else result.failed++
      }
    }
  } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}) }
  const attempts = state.attempts + 1, done = result.failed === 0 || attempts >= MAX_ATTEMPTS
  await writeFile(marker, JSON.stringify({ schemaVersion: 1, attempts, done, ...result }) + '\n', { mode: 0o600 }).catch(() => {})
  log(`tokenworks-import: skills imported=${result.imported} present=${result.present} skipped=${result.skipped} failed=${result.failed}`)
  return result
}
