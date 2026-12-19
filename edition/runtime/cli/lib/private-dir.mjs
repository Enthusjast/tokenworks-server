// 私有目录：建出来并保证权限 0700。
// 只在创建时给 mode 不够：profile 初始化（官方 app-boot 的 initProfile）会先一步把数据目录按默认权限建出来，
// 之后再 mkdir 就是空操作，目录会停在 0775。服务器上同机的其他用户能读到它。
import { chmod, mkdir } from 'node:fs/promises'

/** @param {string} directory */
export async function ensurePrivateDir(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // 目录刚被别人删掉时不必报错；别的错误照常抛。
  await chmod(directory, 0o700).catch(error => { if (error?.code !== 'ENOENT') throw error })
  return directory
}
