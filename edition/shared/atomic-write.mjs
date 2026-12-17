// 原子写：在目标文件旁写一个临时文件、落盘（fsync），再改名替换目标（审计 1215 R4，合并了此前各插件各写一份的做法）。
// 写到一半失败、断电或进程被杀时，目标文件要么是旧内容，要么是完整的新内容；临时文件在任何失败路径上都会删掉。
//
// 统一后的行为（取各份里最严格的）：
//   - 临时文件 `<目标>.<随机 UUID>.tmp`，与目标同目录，独占创建（wx），不会写进别人留下的文件；
//   - 新文件权限默认 0o600，调用方可以按原来的数据文件约定传别的值；
//   - 改名前 fsync；
//   - Windows 上目标正被杀毒软件、索引服务短暂占用时，rename 报 EPERM/EACCES/EBUSY，退避重试几次（合计约 0.6 秒）再报错。
// 不负责建目录：目录的权限由调用方决定。
// 同步版本 writeFileAtomicSync 行为相同，给只能同步写的调用方（tokenworks-bootstrap 的本机模型配置：保存失败要在同一个调用里回滚）；
// 它的 Windows 重试用 Atomics.wait 阻塞等待，只在改名被占用时发生，最长约 0.6 秒。
import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320]
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 改名替换目标；Windows 上目标被短暂占用时退避重试。其他平台和其他错误立即抛出。
 * @param {string} from
 * @param {string} to
 * @param {{platform?: string, renameImpl?: typeof rename, wait?: (ms: number) => Promise<void>}} [options] 测试用
 */
export async function renameReplacing(from, to, { platform = process.platform, renameImpl = rename, wait = sleep } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await renameImpl(from, to)
    } catch (error) {
      if (platform !== 'win32' || !RETRY_CODES.has(error?.code) || attempt >= RETRY_DELAYS_MS.length) throw error
      await wait(RETRY_DELAYS_MS[attempt])
    }
  }
}

/**
 * 原子地写入整个文件。
 * @param {string} file 目标文件，父目录须已存在
 * @param {string | Uint8Array} data 字符串按 UTF-8 写
 * @param {{mode?: number, platform?: string, renameImpl?: typeof rename, wait?: (ms: number) => Promise<void>}} [options]
 *   mode：新文件的权限位（再受 umask 限制），默认 0o600；其余仅供测试
 */
export async function writeFileAtomic(file, data, { mode = 0o600, ...renameOptions } = {}) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', mode)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameReplacing(temporary, file, renameOptions)
  } finally {
    await rm(temporary, { force: true })
  }
}

/**
 * renameReplacing 的同步版本。
 * @param {string} from
 * @param {string} to
 * @param {{platform?: string, renameImpl?: typeof renameSync, wait?: (ms: number) => void}} [options] 测试用
 */
export function renameReplacingSync(from, to, { platform = process.platform, renameImpl = renameSync, wait = sleepSync } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameImpl(from, to)
    } catch (error) {
      if (platform !== 'win32' || !RETRY_CODES.has(error?.code) || attempt >= RETRY_DELAYS_MS.length) throw error
      wait(RETRY_DELAYS_MS[attempt])
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * writeFileAtomic 的同步版本：同样的临时文件、权限、fsync、改名和失败清理。
 * @param {string} file 目标文件，父目录须已存在
 * @param {string | Uint8Array} data 字符串按 UTF-8 写
 * @param {{mode?: number, platform?: string, renameImpl?: typeof renameSync, wait?: (ms: number) => void}} [options]
 */
export function writeFileAtomicSync(file, data, { mode = 0o600, ...renameOptions } = {}) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const descriptor = openSync(temporary, 'wx', mode)
    try {
      const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
      for (let offset = 0; offset < bytes.byteLength;) offset += writeSync(descriptor, bytes, offset, bytes.byteLength - offset)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    renameReplacingSync(temporary, file, renameOptions)
  } finally {
    rmSync(temporary, { force: true })
  }
}
