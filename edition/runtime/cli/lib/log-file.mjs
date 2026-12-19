// 运行日志的追加与轮转（§9）：超过上限就把 runtime.log 改名为 .1、.1 变 .2……只留几份。
// 大小在进程里记着，逐行追加不必每行 stat 一次。
import { appendFile, rename, rm, stat } from 'node:fs/promises'

export const LOG_MAX_BYTES = 8 * 1024 * 1024
export const LOG_GENERATIONS = 3

async function rotate(file, generations) {
  await rm(`${file}.${generations}`, { force: true })
  for (let index = generations - 1; index >= 1; index--) {
    await rename(`${file}.${index}`, `${file}.${index + 1}`).catch(error => { if (error?.code !== 'ENOENT') throw error })
  }
  await rename(file, `${file}.1`).catch(error => { if (error?.code !== 'ENOENT') throw error })
}

/**
 * @param {string} file 日志文件
 * @param {{maxBytes?: number, generations?: number}} [options]
 * @returns {Promise<{size: number, append: (line: string) => Promise<void>}>}
 */
export async function createLogWriter(file, { maxBytes = LOG_MAX_BYTES, generations = LOG_GENERATIONS } = {}) {
  let size = await stat(file).then(info => info.size, () => 0)
  return {
    get size() { return size },
    async append(line) {
      const bytes = Buffer.byteLength(line)
      if (size > 0 && size + bytes > maxBytes) {
        await rotate(file, generations)
        size = 0
      }
      await appendFile(file, line)
      size += bytes
    },
  }
}
