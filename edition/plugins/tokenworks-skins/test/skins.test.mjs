import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SKIN, ORIGINAL_SKIN, SKINS, SKIN_ATTRIBUTE, normalizeSkin, skinBootScript, skinStylesheet } from '../lib/skins.js'

const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
// DSH 色板的内容底色与正文色。
const BG = ['#FFFFFF', '#151517']
const TEXT = ['#0F1115', '#F9FAFB']

test('every skin gives both schemes for every token', () => {
  for (const skin of SKINS) for (const [name, value] of Object.entries(skin.tokens)) {
    assert.equal(value.length, 2, `${skin.id} ${name}`)
    for (const color of value) assert.match(color, /^(#[0-9A-F]{6}|color-mix\(in srgb, #[0-9A-F]{6} \d+%, #[0-9A-F]{6}\))$/, `${skin.id} ${name}`)
  }
})

test('white icons stay readable on the light-mode primary button', () => {
  for (const skin of SKINS.filter(item => item.id !== ORIGINAL_SKIN)) {
    const fill = skin.tokens['--dsw-alias-button-info-fill'][0]
    assert.ok(contrast(fill, '#FFFFFF') >= 4.5, `${skin.id}: ${contrast(fill, '#FFFFFF').toFixed(2)}`)
  }
})

test('accent text stays readable on the content background (WCAG AA)', () => {
  for (const skin of SKINS.filter(item => item.id !== ORIGINAL_SKIN)) for (const name of ['--dsw-alias-state-business-primary', '--dsw-alias-link']) {
    skin.tokens[name].forEach((color, mode) => assert.ok(contrast(color, BG[mode]) >= 4.5, `${skin.id} ${name} ${mode}: ${contrast(color, BG[mode]).toFixed(2)}`))
  }
})

test('body text stays readable on tinted surfaces', () => {
  const surfaces = [
    '--dsw-specific-sidebar-fill',
    '--dsw-specific-sidebar-nav-item-active',
    '--dsw-specific-bubble',
    '--dsw-specific-bubble-highlight',
    '--dsw-alias-state-business-tertiary',
    '--dsw-alias-markdown-inline-code',
    '--dsw-alias-markdown-code-block',
    '--dsw-alias-card-fill',
  ]
  for (const skin of SKINS) for (const name of surfaces) (skin.tokens[name] ?? []).forEach((color, mode) =>
    assert.ok(contrast(TEXT[mode], color) >= 7, `${skin.id} ${name} ${mode}`))
})

test('default light skin uses minimalist neutral surfaces and ink primary button while preserving dark palette', () => {
  const skin = SKINS.find(item => item.id === DEFAULT_SKIN)
  assert.equal(skin.tokens['--dsw-specific-sidebar-fill'][0], '#F3F4F6')
  assert.equal(skin.tokens['--dsw-specific-bubble'][0], '#F2F3F5')
  assert.equal(skin.tokens['--dsw-alias-button-info-fill'][0], '#18181B')
  assert.equal(skin.tokens['--dsw-alias-markdown-inline-code'][0], '#F1F2F4')
  assert.equal(skin.tokens['--dsw-specific-sidebar-fill'][1], '#1E2A3D')
  assert.equal(skin.tokens['--dsw-alias-button-info-fill'][1], '#6FA3E8')
})

test('stylesheet scopes each skin by the html attribute and leaves neutral tokens alone', () => {
  const css = skinStylesheet()
  // DSH redeclares color variables on `body *`, so each skin covers body and every descendant.
  assert.match(css, /html\[data-tw-skin="ustc-blue"\] body,html\[data-tw-skin="ustc-blue"\] body \*\{[^}]*--dsw-alias-state-business-primary:#034EA1/)
  assert.match(css, /html\[data-tw-skin="ustc-blue"\] body\[data-ds-dark-theme\],html\[data-tw-skin="ustc-blue"\] body\[data-ds-dark-theme\] \*\{[^}]*--dsw-alias-state-business-primary:#6FA3E8/)
  assert.doesNotMatch(css, /data-tw-skin="default"/)
  assert.doesNotMatch(css, /button-primary-fill|--dsw-alias-brand-primary:|label-primary/)
})

test('unknown or missing skins fall back to the default, which is USTC Blue', () => {
  assert.equal(DEFAULT_SKIN, 'ustc-blue')
  assert.equal(normalizeSkin(ORIGINAL_SKIN), ORIGINAL_SKIN, 'DSH 原版仍可选择')
  assert.equal(normalizeSkin('ustc-blue'), 'ustc-blue')
  assert.equal(normalizeSkin('nope'), DEFAULT_SKIN)
  assert.equal(normalizeSkin(undefined), DEFAULT_SKIN)
  assert.equal(skinBootScript('x" onload="'), `document.documentElement.setAttribute(${JSON.stringify(SKIN_ATTRIBUTE)},"ustc-blue")`)
})

test('a saved skin that no longer exists does not fail config validation and falls back to default', async () => {
  // 插件入口依赖宿主的 schemastery，这里检查源码：保存值用字符串，不用皮肤枚举。
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.match(source, /skin: z\.string\(\)\.default\(DEFAULT_SKIN\)/)
  assert.doesNotMatch(source, /z\.union/)
  assert.equal(normalizeSkin('retired-skin'), DEFAULT_SKIN)
})
