// service install|uninstall|status（§6.1、附录 C）：写 systemd user 单元，不替用户启用。
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolve } from '../paths.mjs'

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

const unitPath = () => path.join(
  process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.length > 0 ? path.resolve(process.env.XDG_CONFIG_HOME) : path.join(process.env.HOME ?? '', '.config'),
  'systemd', 'user', 'tokenworks.service',
)

function unit(layout) {
  // 启动器：默认 ~/.local/bin/tokenworks；自定义前缀时用前缀里的那一份。
  const launcher = path.join(layout.current, 'bin', 'tokenworks')
  return `[Unit]
Description=TokenWorks Runtime
After=network-online.target

[Service]
Type=simple
ExecStart=${launcher} start --foreground
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })

export async function service(args) {
  const [action] = args
  const layout = resolve()
  const file = unitPath()
  if (action === 'install') {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, unit(layout), { mode: 0o644 })
    out(`已写 ${file}`)
    const reload = systemctl('daemon-reload')
    if (reload.error !== undefined) out('没有找到 systemctl；装好 systemd 后再执行：systemctl --user daemon-reload')
    else if (reload.status !== 0) err(reload.stderr.trim())
    out('启用：systemctl --user enable --now tokenworks.service')
    return 0
  }
  if (action === 'uninstall') {
    await rm(file, { force: true })
    const reload = systemctl('daemon-reload')
    if (reload.error === undefined && reload.status !== 0) err(reload.stderr.trim())
    out(`已删除 ${file}`)
    return 0
  }
  if (action === 'status' || action === undefined) {
    const installed = await readFile(file, 'utf8').then(() => true, () => false)
    out(`单元文件：${installed ? file : '未安装'}`)
    const active = systemctl('is-active', 'tokenworks.service')
    if (active.error !== undefined) out('没有找到 systemctl，无法查询运行状态。')
    else out(`systemd：${active.stdout.trim() || active.stderr.trim()}`)
    return 0
  }
  err('用法：tokenworks service install|uninstall|status')
  return 1
}
