// 磁盘剩余空间（§8.1 的下载前预检）。
import { statfs } from 'node:fs/promises'

/** 目录所在文件系统上非特权用户还能用的字节数。 */
export async function freeBytes(directory) {
  const info = await statfs(directory)
  return info.bavail * info.bsize
}
