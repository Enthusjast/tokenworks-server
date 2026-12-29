// 词元工坊专用的 Qoder 目录：登录状态、设置和日志都由 Qoder CLI 写在这里，不碰 ~/.qoder-cn。
// 插件只在里面写登录脚本和“已登录”标记，从不读取 Qoder 的文件。
import { chmod, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_BASE, workPrefix } from './one-shot.js'

export function createHome(root) {
  const isDirectory = async () => {
    try { return (await lstat(root)).isDirectory() } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }
  return {
    root,
    exists: isDirectory,
    async create() {
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (!await isDirectory()) throw new Error('The Qoder folder is not a normal folder.')
      await chmod(root, 0o700)
    },
    /** 删除目录和异常退出时可能留下的临时目录。rm 不跟随符号链接。 */
    async remove() {
      await rm(root, { recursive: true, force: true, maxRetries: 10 })
      for (const name of await readdir(WORK_BASE)) {
        if (name.startsWith(workPrefix(root))) await rm(join(WORK_BASE, name), { recursive: true, force: true, maxRetries: 10 })
      }
    },
  }
}
