// 工作台背景：占用 conversation.hero.frame，在新会话首页铺一张画布。每次进入新会话首页，停一小会儿自动随机播放一段科大场景，
// 点击空白处再播一段；播放时虚化首页标题，播完该场景的标语留在标题位置（见 stage.js）。
// 官方 ui-brand-official 也注册这个槽位画鲸鱼；该槽位是 hoc，多个注册会叠在一起，
// 所以发行版把官方条目关掉（edition/desktop/distribution-policy.json）。

import { createElement as h, useLayoutEffect, useRef } from 'react'
import { SCENES } from './scenes.js'
import { attachHeroStage, ensureStyle, isBlankClick } from './stage.js'

export const inject = ['slots']

export function HeroScenes({ hero, children }) {
  const layer = useRef(null)
  const slogan = useRef(null)
  const canvas = useRef(null)
  const stage = useRef(undefined)
  // 布局副作用在所有 ref 就位之后运行；离开首页（hero 变 false）时拆掉舞台，标题随之复原。
  useLayoutEffect(() => {
    if (!hero || layer.current === null || slogan.current === null || canvas.current === null) return undefined
    const current = attachHeroStage({ layer: layer.current, canvas: canvas.current, slogan: slogan.current, scenes: SCENES, autoplay: true })
    stage.current = current
    return () => {
      current.dispose()
      stage.current = undefined
    }
  }, [hero])
  const onClick = event => {
    if (stage.current !== undefined && isBlankClick(event)) stage.current.play()
  }
  return h('div', { ref: layer, className: 'tw-hero-scenes-layer', onClick },
    hero ? h('div', { ref: slogan, className: 'tw-hero-slogan', 'aria-hidden': 'true' }) : null,
    hero ? h('canvas', { ref: canvas, className: 'tw-hero-scenes-canvas', 'data-home-scenes': '', 'aria-hidden': 'true' }) : null,
    children)
}

export function apply(ctx) {
  ensureStyle()
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({ name: 'conversation.hero.frame', id: 'ustc-hero-scenes' }, HeroScenes))
}
