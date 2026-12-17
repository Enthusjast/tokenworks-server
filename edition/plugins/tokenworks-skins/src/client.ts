// 「设置 → 通用」中的皮肤行：选择后立即切换 <html data-tw-skin>，并经设置服务保存。

import { createElement, useSyncExternalStore } from 'react'
import { ORIGINAL_SKIN, SKINS, SKIN_ATTRIBUTE, normalizeSkin } from '../lib/skins.js'

export const inject = ['slots', 'configForms']

const ENTRY_ID = 'tokenworks-skins'
const h = createElement

interface SkinForm {
  getSnapshot(): { value?: { skin?: unknown } }
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<unknown>
}

/** 与 bootstrap 的菜单一致：跟随 <html lang>。 */
const uiZh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')

export function currentSkin(form: SkinForm): string {
  return normalizeSkin(form.getSnapshot().value?.skin)
}

export function applySkin(id: string): void {
  const skin = normalizeSkin(id)
  document.documentElement.setAttribute(SKIN_ATTRIBUTE, skin)
  // Windows 标题栏按钮（最小化/最大化/关闭）的底色由 DSH 预加载脚本同步，它只监听 <body> 的 style，
  // 不看 <html data-tw-skin>：在 body 上写一个标记触发它立即取新配色，否则要等下一次别的变化才更新。
  document.body?.style.setProperty('--tw-skin', skin)
}

// 分隔线写在样式表里：DSH「通用」页用 `>:last-child{border-bottom:none}` 去掉最后一行的线，行内样式会盖过它。
const ROW_CSS = '.tw-skin-row{border-bottom:.5px solid var(--dsw-alias-border-l2)}'
const group = { display: 'flex', flexDirection: 'column', gap: 8, padding: '16px 0' } as const
const title = { fontSize: 14, lineHeight: '20px', color: 'var(--dsw-alias-label-primary)' } as const
// 与「外观」行同一套卡片样式，但色块与名称横排、高度约为其一半，两列两行。
const row = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 } as const
const cube = {
  boxSizing: 'border-box', minWidth: 0, display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  padding: '9px 12px', border: '0.5px solid var(--dsw-alias-border-l4)', borderRadius: 'var(--dsw-radius-xl)',
  background: 'transparent', font: 'inherit', fontSize: 14, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', whiteSpace: 'nowrap',
} as const
// 选中态与 DSH 模式卡片（dsh-client-ui-agent-preset 的 cardActive）相同。
const selected = { background: 'var(--dsw-alias-bg-module-platform)', borderColor: 'var(--dsw-static-neutral-bluish-400)' } as const

function Swatch({ colors }: { colors: string[] }) {
  return h('span', {
    'aria-hidden': 'true',
    style: { flexShrink: 0, width: 18, height: 18, borderRadius: 999, border: '0.5px solid var(--dsw-alias-border-l4)', background: `linear-gradient(135deg, ${colors[0]} 50%, ${colors[1]} 50%)` },
  })
}

function SkinRow({ form }: { form: SkinForm }) {
  const skin = useSyncExternalStore(form.subscribe.bind(form), () => currentSkin(form))
  const zh = uiZh()
  const choose = (id: string) => {
    applySkin(id)
    void form.set('skin', id).catch(() => applySkin(currentSkin(form)))
  }
  return h('div', { className: 'tw-skin-row', style: group },
    h('div', { style: title }, zh ? '配色' : 'Color scheme'),
    h('div', { style: row, role: 'group', 'aria-label': zh ? '配色' : 'Color scheme' },
      ...SKINS.map(item => h('button', {
        key: item.id, type: 'button', 'aria-pressed': skin === item.id,
        style: skin === item.id ? { ...cube, ...selected } : cube,
        onClick: () => choose(item.id),
      }, h(Swatch, { colors: item.swatch }), zh ? item.name : item.nameEn))),
    h('style', null, ROW_CSS))
}

export function apply(ctx: any): void {
  const form: SkinForm = ctx.configForms.get(ENTRY_ID)
  // 保存值以设置服务为准：其他窗口改动或写入失败回滚时同步属性。设置尚未加载时
  // 保留首屏脚本写入的属性，避免闪回默认配色。
  const follow = () => { if (form.getSnapshot().value) applySkin(currentSkin(form)) }
  follow()
  ctx.effect(() => form.subscribe(follow), 'tokenworks-skins: follow saved skin')
  ctx.effect(() => () => applySkin(ORIGINAL_SKIN), 'tokenworks-skins: restore the DSH palette on unload')
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'tokenworks-skin',
    order: 10.5,
    inject: () => ({ form }),
  }, SkinRow))
}
