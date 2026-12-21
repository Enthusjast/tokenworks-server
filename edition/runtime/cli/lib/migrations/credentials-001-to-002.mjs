// 凭据 schema 1 → 2：数据目录与 tokenworks-remote 插件目录收紧到 0700。
// （owner 确认口令的摘要文件已随口令机制取消，不再处理。）
import path from 'node:path'

export async function migrate({ layout, setMode, note }) {
  if (await setMode(layout.dataHome, 0o700)) note('数据目录权限收紧到 700')
  if (await setMode(path.join(layout.dataHome, 'tokenworks-remote'), 0o700)) note('tokenworks-remote 目录权限收紧到 700')
}
