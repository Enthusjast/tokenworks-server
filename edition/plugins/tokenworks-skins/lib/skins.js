// 皮肤色板与样式表：宿主（首屏注入）、客户端（切换）与测试共用。
// 覆盖强调色、主按钮、DSH 蓝色色阶与几处底色；正文与中性背景保持 DSH 默认。每个值都给浅色与深色两套。
// 侧栏底色由 DSH 以约 40% 透明度叠加，所以取色要比目标色更深。

// 词元工坊默认用科大蓝；「DSH 原版」是不覆盖任何颜色的官方原样，卸载插件时恢复到它。
export const DEFAULT_SKIN = 'ustc-blue'
export const ORIGINAL_SKIN = 'default'
export const SKIN_ATTRIBUTE = 'data-tw-skin'

/** 色板：键为 DSH 颜色变量，值为 [浅色, 深色]。 */
export const SKINS = [
  { id: 'default', name: 'DSH 原版', nameEn: 'DSH Original', swatch: ['#4176E6', '#7AAAFF'], tokens: {} },
  {
    id: 'ustc-blue', name: '科大蓝', nameEn: 'USTC Blue', swatch: ['#034EA1', '#6FA3E8'],
    tokens: {
      // 浅色默认采用反重力极简白：中性浅灰外框/侧栏 + 纯白主画布 + 墨黑主按钮，科大蓝仅作克制点缀；深色保持原调。
      '--dsw-alias-state-business-primary': ['#034EA1', '#6FA3E8'],
      '--dsw-alias-link': ['#034EA1', '#6FA3E8'],
      '--dsw-alias-brand-primary-new-colorprimary-new-color': ['#034EA1', '#6FA3E8'],
      '--dsw-alias-state-business-tertiary': ['#EDF2FA', '#1E3352'],
      '--dsw-specific-sidebar-fill': ['#F3F4F6', '#1E2A3D'],
      '--dsw-specific-sidebar-nav-item-active': ['#E6E8EC', '#43454A'],
      '--dsw-specific-sidebar-nav-item-active-accent': ['#E6E8EC', '#22314A'],
      '--dsw-specific-bubble': ['#F2F3F5', '#1C2738'],
      '--dsw-specific-bubble-highlight': ['#E5E7EB', '#2A3D5C'],
      '--dsw-alias-button-info-fill': ['#18181B', '#6FA3E8'],
      '--dsw-alias-button-info-hover': ['#323238', '#034EA1'],
      '--dsw-alias-markdown-inline-code': ['#F1F2F4', '#292929'],
      '--dsw-alias-markdown-code-block': ['#F6F7F8', '#1B1B1C'],
      '--dsw-alias-markdown-code-block-banner': ['#EFEFF2', '#2C2C2E'],
      '--dsw-alias-card-fill': ['#F7F8F9', '#212123'],
      '--dsw-alias-card-fill-hover': ['#EFF1F4', '#292929'],
      '--dsw-alias-label-deep-diving': ['color-mix(in srgb, #034EA1 70%, #172554)', 'color-mix(in srgb, #6FA3E8 55%, #ADB2B8)'],
      '--dsw-alias-label-deep-diving-shimmer': ['color-mix(in srgb, #034EA1 30%, #172554)', 'color-mix(in srgb, #6FA3E8 25%, #ADB2B8)'],
      '--dsw-static-deepseek-500': ['#034EA1', '#034EA1'],
      '--dsw-static-deepseek-400': ['#6FA3E8', '#6FA3E8'],
      '--dsw-static-deepseek-50': ['#F2F3F5', '#EAF1FA'],
    },
  },
  {
    id: 'lake-teal', name: '眼镜湖青', nameEn: 'Lake Teal', swatch: ['#0F7C78', '#4FC2B8'],
    tokens: {
      '--dsw-alias-state-business-primary': ['#0F7C78', '#4FC2B8'],
      '--dsw-alias-link': ['#0F7C78', '#4FC2B8'],
      '--dsw-alias-brand-primary-new-colorprimary-new-color': ['#0F7C78', '#4FC2B8'],
      '--dsw-alias-state-business-tertiary': ['#DDF1EF', '#173533'],
      '--dsw-specific-sidebar-fill': ['#D3EBE7', '#1A2827'],
      '--dsw-specific-sidebar-nav-item-active-accent': ['#D6ECE9', '#1F3432'],
      '--dsw-specific-bubble': ['#E6F4F2', '#1A2B2A'],
      '--dsw-specific-bubble-highlight': ['#C4E5E1', '#27403E'],
      '--dsw-alias-button-info-fill': ['#0F7C78', '#4FC2B8'],
      '--dsw-alias-button-info-hover': ['#2E9690', '#0F7C78'],
      '--dsw-alias-label-deep-diving': ['color-mix(in srgb, #0F7C78 70%, #172554)', 'color-mix(in srgb, #4FC2B8 55%, #ADB2B8)'],
      '--dsw-alias-label-deep-diving-shimmer': ['color-mix(in srgb, #0F7C78 30%, #172554)', 'color-mix(in srgb, #4FC2B8 25%, #ADB2B8)'],
      '--dsw-static-deepseek-500': ['#0F7C78', '#0F7C78'],
      '--dsw-static-deepseek-400': ['#4FC2B8', '#4FC2B8'],
      '--dsw-static-deepseek-50': ['#E6F4F2', '#E6F4F2'],
    },
  },
  {
    id: 'sakura', name: '樱花粉', nameEn: 'Sakura', swatch: ['#C2477A', '#F08CB4'],
    tokens: {
      '--dsw-alias-state-business-primary': ['#C2477A', '#F08CB4'],
      '--dsw-alias-link': ['#C2477A', '#F08CB4'],
      '--dsw-alias-brand-primary-new-colorprimary-new-color': ['#C2477A', '#F08CB4'],
      '--dsw-alias-state-business-tertiary': ['#FBE4EE', '#3D2130'],
      '--dsw-specific-sidebar-fill': ['#F6D8E4', '#2A1D23'],
      '--dsw-specific-sidebar-nav-item-active-accent': ['#F7DCE7', '#3A2430'],
      '--dsw-specific-bubble': ['#FCEAF1', '#2C1E25'],
      '--dsw-specific-bubble-highlight': ['#F5CFDE', '#46303B'],
      '--dsw-alias-button-info-fill': ['#C2477A', '#F08CB4'],
      '--dsw-alias-button-info-hover': ['#D2678F', '#C2477A'],
      '--dsw-alias-label-deep-diving': ['color-mix(in srgb, #C2477A 70%, #172554)', 'color-mix(in srgb, #F08CB4 55%, #ADB2B8)'],
      '--dsw-alias-label-deep-diving-shimmer': ['color-mix(in srgb, #C2477A 30%, #172554)', 'color-mix(in srgb, #F08CB4 25%, #ADB2B8)'],
      '--dsw-static-deepseek-500': ['#C2477A', '#C2477A'],
      '--dsw-static-deepseek-400': ['#F08CB4', '#F08CB4'],
      '--dsw-static-deepseek-50': ['#FCEAF1', '#FCEAF1'],
    },
  },
]

export const SKIN_IDS = SKINS.map(skin => skin.id)

export function normalizeSkin(id) {
  return SKIN_IDS.includes(id) ? id : DEFAULT_SKIN
}

/**
 * 所有皮肤的样式表。选择器以 <html data-tw-skin> 区分皮肤，优先级高于 DSH 色板的
 * body / body[data-ds-dark-theme]，因此注入顺序无关；切换皮肤只需改属性。
 */
export function skinStylesheet() {
  const rules = []
  for (const skin of SKINS) {
    const entries = Object.entries(skin.tokens)
    if (entries.length === 0) continue
    // DSH 在 `body, body *` 上逐元素重新声明颜色变量，所以皮肤也要覆盖到每个后代元素。
    const scope = `html[${SKIN_ATTRIBUTE}="${skin.id}"] body`
    const dark = `${scope}[data-ds-dark-theme]`
    rules.push(`${scope},${scope} *{${entries.map(([name, [light]]) => `${name}:${light}`).join(';')}}`)
    rules.push(`${dark},${dark} *{${entries.map(([name, [, darkValue]]) => `${name}:${darkValue}`).join(';')}}`)
  }
  return rules.join('\n')
}

/** 首屏脚本：在插件加载前给 <html> 标上已保存的皮肤。 */
export function skinBootScript(id) {
  return `document.documentElement.setAttribute(${JSON.stringify(SKIN_ATTRIBUTE)},${JSON.stringify(normalizeSkin(id))})`
}
