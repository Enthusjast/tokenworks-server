// 「远程控制」页里嵌入 dsh-wechat 自己的设置（MOBILE-BRIDGE.md §16.6）。不依赖界面库，可以单独测试。

/**
 * dsh-wechat 在 settings.section 里注册的那一页（id wechat）。它被停用时没有；启用后（热加载）会出现。
 * 读的是官方插槽账本（ctx.slots.entries / subscribe），和设置导航自己用的是同一套。
 */
export function wechatSectionSource(slots, locale) {
  let cached
  let cachedComponent
  const current = () => {
    const entry = slots.entries('settings.section').find(item => item.options?.id === 'wechat')
    if (!entry) { cached = undefined; cachedComponent = undefined; return undefined }
    if (entry.component !== cachedComponent) {
      cachedComponent = entry.component
      cached = { component: entry.component, t: entry.locale ? locale.bind(entry.locale) : key => key }
    }
    return cached
  }
  return { current, subscribe: listener => slots.subscribe('settings.section', listener) }
}
