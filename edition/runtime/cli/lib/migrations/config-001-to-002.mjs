// 配置 schema 1 → 2：把明文口令从 env 里拿掉。
// 监督进程虽然不继承 TOKENWORKS_REMOTE_PASSPHRASE，但把它写在配置文件的 env 里等于把口令留在磁盘上；
// 口令只该经 remotePassphraseFile 传。
import { readFile } from 'node:fs/promises'

const SECRET_ENV = ['TOKENWORKS_REMOTE_PASSPHRASE']

export async function migrate({ layout, rewrite, note }) {
  let raw
  try { raw = JSON.parse(await readFile(layout.configFile, 'utf8')) } catch (error) {
    if (error?.code !== 'ENOENT') note('配置文件不是合法的 JSON，留给 tokenworks start 报错')
    return
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || raw.env === null || typeof raw.env !== 'object' || Array.isArray(raw.env)) return
  const leaked = SECRET_ENV.filter(name => typeof raw.env[name] === 'string')
  if (leaked.length === 0) return
  await rewrite(layout.configFile, `${JSON.stringify({ ...raw, env: Object.fromEntries(Object.entries(raw.env).filter(([name]) => !leaked.includes(name))) }, null, 2)}\n`)
  note(`从 env 里去掉了明文口令：${leaked.join('、')}`)
}
