// 凭据 schema 1 → 2：数据目录、tokenworks-remote 插件目录与 owner 确认口令的摘要文件收紧到 0700 / 0600。
import path from 'node:path'
import { ownerConfirmFile } from '../owner-passphrase.mjs'

export async function migrate({ layout, setMode, note }) {
  const digest = ownerConfirmFile(layout.dataHome)
  if (await setMode(layout.dataHome, 0o700)) note('数据目录权限收紧到 700')
  if (await setMode(path.dirname(digest), 0o700)) note('tokenworks-remote 目录权限收紧到 700')
  if (await setMode(digest, 0o600)) note('owner 确认摘要文件权限收紧到 600')
}
