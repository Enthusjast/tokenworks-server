// 设置页左侧菜单的统一顺序，作为 settingsSectionOrder 服务提供给官方设置导航（见 deepseek.patch）。
// 每一百是一组，跨组处导航画分隔线：常用 0–99、功能 100–199、数据 200–299、维护 300–399。
// 各插件不用改自己的 order；这里没有列出的菜单项排在「功能」组末尾。校园配置和导入旧会话不在设置菜单里（启动闸门和自动导入代替）；故障诊断是「关于」页里的一行；技能只在侧栏；「内置插件」排在功能组最后，只在打开开发者工具后显示（extension-policy.js）。
// 「远程控制」（tokenworks-remote）下面紧挨着「微信控制」（tokenworks-wechat，同一个插件注册，替代 dsh-wechat 自己的「微信」一项，微信停用时也不消失）；
// 学校没开放手机远程、这两页不出现时，微信照旧是它自己的一项，排在同一个位置。
export const SETTINGS_GROUPS = [
  ['常用', ['general', 'models', 'agent-presets']],
  ['功能', ['mail-assistant', 'tokenworks-remote', 'tokenworks-wechat', 'wechat', 'desktop-pet', 'tokenworks-next-turn-ghost', 'plugins']],
  ['数据', ['activity-insights', 'archive-manager']],
  ['维护', ['tokenworks-about']],
]
const UNLISTED = 190
const ORDER = new Map(SETTINGS_GROUPS.flatMap(([, ids], group) => ids.map((id, index) => [id, group * 100 + index * 10])))

/** 菜单项的排序值；没有列出的放在「功能」组末尾。 */
export function settingsSectionOrder(id) {
  return ORDER.get(id) ?? UNLISTED
}
