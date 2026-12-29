// 登录的公共部分：找到官方 CLI、记录是否已登录，以及终端登录脚本（浏览器登录没能开始时才用，见 browser-login.js）。
// 登录由 Qoder CLI 自己完成，插件看不到凭据。
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import { readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

const MARKER = '.tokenworks-signed-in'
const EXPIRED = '.tokenworks-expired'
const SCRIPT = /^sign-in-[\da-f-]+\.command$/

/** 只在用户输入 /qoder on 或确认发送后才会用到；找到不等于运行。 */
export function findCli(env = process.env, home = homedir(), platform = process.platform) {
  const fromPath = (env.PATH ?? '').split(delimiter).filter(isAbsolute)
  const own = join(home, '.qoder-cn/bin/qoderclicn')
  if (platform === 'win32') {
    // 只认 .exe：npm 装的 .cmd 和 Qoder IDE 的 qodercn.cmd 都经 cmd.exe 转发，会丢掉空参数，--tools "" 就失效了。
    return [...fromPath, own, join(home, '.local/bin')].map(dir => join(dir, 'qoderclicn.exe')).find(path => isRunnable(path, platform)) ?? newestVersion(own)
  }
  // 从访达启动的应用 PATH 很短，补上常见安装位置。
  const usual = [join(home, '.local/bin'), own, '/opt/homebrew/bin', '/usr/local/bin']
  // 找 CLI 本体 qoderclicn。qodercn 可能只是 Qoder IDE 放的转发脚本，没装 CLI 时也在，不能当作已安装。
  return [...fromPath, ...usual].map(dir => join(dir, 'qoderclicn')).find(path => isRunnable(path, platform)) ?? ''
}

/** Windows 上建符号链接要额外权限，可能只有带版本号的文件，取最新的正式版本。 */
function newestVersion(dir) {
  let names
  try { names = readdirSync(dir) } catch { return '' }
  const versions = names.map(name => /^qoderclicn-(\d+)\.(\d+)\.(\d+)\.exe$/.exec(name)).filter(Boolean)
  versions.sort((a, b) => b[1] - a[1] || b[2] - a[2] || b[3] - a[3])
  return versions.map(match => join(dir, match[0])).find(path => isRunnable(path, 'win32')) ?? ''
}

export function isRunnable(path, platform = process.platform) {
  if (platform === 'win32' && !/\.exe$/i.test(path)) return false
  try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
}

const quote = value => `'${value.replaceAll('\'', '\'\\\'\'')}'`

export function createSignIn(root) {
  const marker = join(root, MARKER), expired = join(root, EXPIRED)
  const clearScripts = async () => {
    for (const name of await readdir(root)) if (SCRIPT.test(name)) await rm(join(root, name), { force: true })
  }
  return {
    done: () => existsSync(marker),
    expired: () => existsSync(expired),
    /** 登录过期后调用：记下来，重启后也能提示重新登录。 */
    expire: () => rename(marker, expired).catch(() => {}),
    /** 后台登录成功后留下标记。 */
    async complete() {
      await writeFile(marker, '', { mode: 0o600 })
      await rm(expired, { force: true })
    },
    /** 作废还开着的终端登录。 */
    clearScripts,
    /** 写终端登录脚本，返回路径。只有 login 成功结束才留下标记。 */
    async prepare(cliPath, say) {
      await clearScripts() // 旧窗口里的登录随之作废
      const script = join(root, `sign-in-${randomUUID()}.command`)
      await writeFile(script, `#!/bin/sh
for name in $(env | sed -n 's/^\\(QODER[A-Za-z0-9_]*\\)=.*/\\1/p'); do unset "$name"; done
dir=${quote(root)}
export QODERCN_CONFIG_DIR="$dir"
clear
echo ${quote(say.start)}
echo
${quote(cliPath)} login
code=$?
echo
if [ ! -e "$0" ]; then
  # 登录期间用户关闭了 Qoder 或重新开始登录：这次作废，不留下文件。
  set -- "$dir"/sign-in-*.command
  if [ ! -e "$1" ] && [ ! -e "$dir/${MARKER}" ]; then rm -rf -- "$dir"; fi
  echo ${quote(say.stale)}
elif [ "$code" = 0 ]; then
  : > "$dir/${MARKER}"
  rm -f -- "$dir/${EXPIRED}"
  echo ${quote(say.ok)}
  rm -f -- "$0"
else
  echo ${quote(say.failed)}
  rm -f -- "$0"
fi
`, { mode: 0o700 })
      return script
    },
    command: script => `sh ${quote(script)}`,
  }
}
