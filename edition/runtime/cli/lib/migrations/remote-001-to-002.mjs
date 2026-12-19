// 远程口令 schema 1 → 2：状态目录与手机远程的私钥包装口令文件收紧到 0700 / 0600。
import path from 'node:path'

export async function migrate({ layout, setMode, note }) {
  if (await setMode(layout.stateHome, 0o700)) note('状态目录权限收紧到 700')
  if (await setMode(path.join(layout.stateHome, 'remote-passphrase'), 0o600)) note('手机远程口令文件权限收紧到 600')
}
