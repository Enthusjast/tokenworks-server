// 学校邮件助手（dsh-mail-assistant）的词元工坊部分，两块：
// - 发信确认与学校邮箱拦截（guard.js）：每次发信都弹确认（完全访问也弹）、非学校邮箱或没登录学校账号时邮件工具一律拒绝。
// - 学校邮箱预设（defaults.js）：补学校服务器、登录后填邮箱、换账号时清授权码；设置页在 src/client.ts。
// 0.3.3 前这是两个插件（tokenworks-mail-guard、tokenworks-mail-defaults），分开是为了发信确认不被登录、设置服务拖累。
// 合并后靠注入方式保住这一点：
// - 插件本身不声明必需服务（inject 为空），任何服务缺席都不妨碍它激活；
// - 拦截先注册，只用可选注入读 settings、oidcAccounts，读不到时一律按拦下处理（guard.js）；
// - 预设部分放在可选注入的回调里，两个服务都在才运行；它抛错只记一条日志，不影响已注册的拦截。
// 插件 id、包名沿用 tokenworks-mail-guard：用户在「插件」页关过「学校邮箱预设」的，那条覆盖指向的 id 不复存在，
// 启动时被跳过，发信确认不会跟着被关掉（取向是拦下而不是放行）。详见 README。
import { applyGuard } from './guard.js'
import { applyDefaults, DEFAULTS_INJECT } from './defaults.js'

export * from './guard.js'
export * from './defaults.js'

export const name = 'tokenworks-mail-guard'
export const inject = []

export function apply(ctx, config = {}) {
  applyGuard(ctx, config)
  ctx.inject(DEFAULTS_INJECT, (child) => {
    try { applyDefaults(child, config) } catch (error) {
      child.logger?.warn?.(`tokenworks-mail-defaults: 学校邮箱预设未能启动：${error?.code ?? error?.name ?? 'error'}`)
    }
  })
}

export default { name, inject, apply }
