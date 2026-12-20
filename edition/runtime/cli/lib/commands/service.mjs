// service install|uninstall|status（§6.1、附录 C、§7.4）：写 systemd user 单元，不替用户启用。
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { EXIT, failure } from '../errors.mjs'
import { parseMachineOptions } from '../options.mjs'
import { emitJson, err, out } from '../output.mjs'
import { resolve } from '../paths.mjs'

const unitPath = () => path.join(
  process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.length > 0 ? path.resolve(process.env.XDG_CONFIG_HOME) : path.join(process.env.HOME ?? '', '.config'),
  'systemd', 'user', 'tokenworks.service',
)

/** 单元文件的内容（§7.4）。导出给测试核对。 */
export function unit(layout) {
  // 启动器：默认 ~/.local/bin/tokenworks；自定义前缀时用前缀里的那一份。
  const launcher = path.join(layout.current, 'bin', 'tokenworks')
  return `[Unit]
Description=TokenWorks Runtime
After=network-online.target
# 反复起不来就停手，别无限重启。
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
Type=simple
ExecStart=${launcher} start --foreground
# 停止时由 systemd 收掉整个 cgroup：Host、Office、Chrome 一并结束。
KillMode=control-group
TimeoutStopSec=40
Restart=on-failure
RestartSec=5
# 3 = 已经在运行：监督进程拿不到实例锁时退出码是 3，不该被当成故障重启。
RestartPreventExitStatus=3
UMask=0077
# 资源上限按 Office、Chrome 与模型任务的实测再调。
MemoryMax=8G
TasksMax=512
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
`
}

const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })

/** tokenworks.service 现在是不是 active（systemd 托管着）：升级与回退时由 systemd 负责重启。 */
export function serviceActive() {
  const active = systemctl('is-active', 'tokenworks.service')
  return active.error === undefined && active.status === 0 && active.stdout.trim() === 'active'
}

/** 删掉单元文件并让 systemd 重新加载（uninstall 与卸载共用）；返回单元文件路径。 */
export async function removeUnit() {
  const file = unitPath()
  await rm(file, { force: true })
  const reload = systemctl('daemon-reload')
  if (reload.error === undefined && reload.status !== 0) err(reload.stderr.trim())
  return file
}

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
    out(`启用：systemctl --user enable --now ${unitName(layout)}`)
    out('无人值守（退出登录后继续运行）：sudo loginctl enable-linger $USER')
    return EXIT.ok
  }
  if (action === 'uninstall') {
    await removeUnit()
    out(`已删除 ${file}`)
    return EXIT.ok
  }
  if (action === 'status' || action === undefined) {
    const options = parseMachineOptions(action === undefined ? args : args.slice(1))
    const installed = await readFile(file, 'utf8').then(() => true, () => false)
    const active = systemctl('is-active', 'tokenworks.service')
    const state = active.error !== undefined ? null : active.stdout.trim() || active.stderr.trim() || 'unknown'
    if (options.json === true) {
      emitJson({ ok: true, unitFile: file, installed, active: serviceActive(), state })
      return EXIT.ok
    }
    out(`单元文件：${installed ? file : '未安装'}`)
    if (state === null) out('没有找到 systemctl，无法查询运行状态。')
    else out(`systemd：${state}`)
    return EXIT.ok
  }
  throw failure('usage', '用法：tokenworks service install|uninstall|status')
}
