// 电脑上的系统通知（桌宠插件的通知服务，protocol 1）。remote-trust.md §4.4「电脑上看得见手机在操作」，评审中 4。
//
// - 有手机请求接入：需要处理，点开到「远程控制」页核对确认；通知里不放「信任」按钮（MOBILE-BRIDGE.md §9.4）。
// - 手机已连接：连上时弹出；连着时一直留在托盘菜单和桌宠的待办里，充当「远程中」标识，能看到是哪台手机；断开时撤掉。
// - 手机批准了越出沙箱的申请（负责人 12-10 允许，审计 M-2(a)）：每批准一次弹一条，写明哪台手机、什么工具。
// 没有通知服务（无界面的 dsh、桌面服务停用）时什么都不做，设置页照常显示。

const SECTION = 'tokenworks-remote'

/**
 * 设备名和工具名来自手机或模型：控制字符、看不见的格式字符（Cf，含零宽字符、方向覆盖符、BOM）、行分隔符和段分隔符
 * （U+2028、U+2029）换成空格，免得拼出假的一行或改变文字顺序（审计 S-5、M-2(a)）。清完为空时用 fallback。
 */
export function displayName(value, fallback = '手机') {
  const cleaned = String(value ?? '').replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u180e]/gu, ' ').replace(/\s+/gu, ' ').trim()
  return [...(cleaned || fallback)].slice(0, 64).join('')
}

export class DesktopNotices {
  /** @param {{ get: (name: string) => any }} ctx 插件的 Context（取 notifications 服务、登记随插件释放） */
  constructor(ctx, log) {
    this.ctx = ctx
    this.log = log
    this.handle = undefined
  }

  #source() {
    if (this.handle && !this.handle.signal?.aborted) return this.handle
    const notifications = this.ctx.get('notifications')
    if (!notifications?.register || notifications.version !== 1) return undefined
    this.handle = notifications.register(this.ctx, {
      version: 1, source: 'tokenworks-remote', label: '手机远程',
      events: [
        { id: 'enrollment', label: '有手机请求接入', level: 'warning', requiresAction: true, actions: ['open'] },
        { id: 'connected', label: '手机远程连接中', level: 'info', requiresAction: true, actions: ['open'] },
        { id: 'escalation', label: '手机批准了越出沙箱的操作', level: 'warning', requiresAction: false, actions: ['open'] },
      ],
      // 点开只打开设置页，不做任何操作。
      onAction: async () => ({ section: SECTION }),
    })
    return this.handle
  }

  notify(event) {
    try {
      const handle = this.#source()
      if (!handle) return
      const name = displayName(event.name)
      const label = event.platform ? `${name}（${displayName(event.platform, '')}）` : name
      const target = { section: SECTION }
      if (event.type === 'enrollment') {
        void handle.publish({ id: 'enrollment', event: 'enrollment', title: '有手机请求接入这台电脑',
          preview: `${label} · 请到「设置 → 远程控制」核对并确认`.slice(0, 400), target }, { renotify: true }).catch(() => undefined)
      } else if (event.type === 'enrollment-ended') {
        handle.withdraw('enrollment')
      } else if (event.type === 'connected') {
        void handle.publish({ id: `connected:${event.deviceId}`, event: 'connected', title: `远程中：${name} 已连接`.slice(0, 120),
          preview: `${label}正在远程控制这台电脑。不是你本人在操作的话，到「设置 → 远程控制」移除这台手机。`.slice(0, 400), target }, { renotify: true }).catch(() => undefined)
      } else if (event.type === 'disconnected') {
        handle.withdraw(`connected:${event.deviceId}`)
      } else if (event.type === 'escalation-allowed') {
        const tool = displayName(event.toolName, 'tool')
        void handle.publish({ id: `escalation:${event.approvalId}`, event: 'escalation', title: `手机 ${name} 批准了一条越出沙箱的操作：${tool}`.slice(0, 120),
          preview: `${label}刚刚批准了「${tool}」越出沙箱执行，它不受工作区限制。不是你本人在操作的话，到「设置 → 远程控制」移除这台手机。`.slice(0, 400), target }, { renotify: true }).catch(() => undefined)
      }
    } catch (error) { this.log?.('warn', `desktop notification failed: ${error?.message ?? error}`) }
  }
}
