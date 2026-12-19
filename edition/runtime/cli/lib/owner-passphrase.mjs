// owner 确认口令的首次设置（docs/planning/TOKENWORKS-RUNTIME.md §10.2）。
// 摘要文件的格式与 edition/plugins/tokenworks-remote/lib/owner-confirm.js 读的那一份相同（版本 1、scrypt、0600）。
// 不经 Host RPC：只有网关凭据的人若也能设口令，owner 确认就挡不住任何人了。口令本身不落盘，只写摘要。
import { randomBytes, scrypt as scryptCallback } from 'node:crypto'
import { open, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { ensurePrivateDir } from './private-dir.mjs'

const scrypt = promisify(scryptCallback)
const PARAMS = Object.freeze({ N: 32768, r: 8, p: 1 })
const MAXMEM = 64 * 1024 * 1024
const KEY_BYTES = 32
const SALT_BYTES = 16

export const MIN_PASSPHRASE_LENGTH = 8
export const MAX_PASSPHRASE_LENGTH = 512

/** 插件的数据目录是 <DSH_HOME>/tokenworks-remote，摘要是其中的 owner-confirm.json。 */
export const ownerConfirmFile = dataHome => path.join(dataHome, 'tokenworks-remote', 'owner-confirm.json')

const failure = (code, message) => Object.assign(new Error(message), { code })

/**
 * 第一次设置：已经有摘要文件时拒绝（换口令走 `tokenworks remote passphrase rotate`，要带旧口令）。
 * @param {string} dataHome DSH 数据目录
 * @param {string} passphrase 口令，至少 8 个字符
 * @returns {Promise<{file: string}>}
 */
export async function writeOwnerPassphrase(dataHome, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw failure('passphrase-too-short', `owner 口令需要 ${MIN_PASSPHRASE_LENGTH}–${MAX_PASSPHRASE_LENGTH} 个字符`)
  }
  const file = ownerConfirmFile(dataHome)
  const exists = await stat(file).then(() => true, error => {
    if (error?.code === 'ENOENT') return false
    throw failure('confirm-file-unreadable', '读不了 owner 确认文件')
  })
  if (exists) throw failure('confirm-already-configured', '已经有 owner 口令；用 tokenworks remote passphrase rotate 换')
  const salt = randomBytes(SALT_BYTES)
  const digest = await scrypt(passphrase, salt, KEY_BYTES, { ...PARAMS, maxmem: MAXMEM })
  try {
    await ensurePrivateDir(path.dirname(file))
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify({
        version: 1, algorithm: 'scrypt', params: PARAMS, salt: salt.toString('base64'), digest: digest.toString('base64'),
      }, null, 2)}\n`)
      await handle.sync()
    } finally { await handle.close() }
    await rename(temporary, file)
  } finally { digest.fill(0) }
  return { file }
}
