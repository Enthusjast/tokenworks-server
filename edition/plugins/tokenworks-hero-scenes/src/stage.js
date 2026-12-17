// 工作台舞台：播放时首页标题虚化隐去，把画面让给动画；画面开始淡出时，这段场景的标语在标题位置浮现
// （字距由宽收拢、由虚到实，与淡出的画面交叠），并一直留在那里，直到离开首页或播放下一段。
// 进入首页后停一小会儿自动随机播放一段。不适合播放（系统要求减少动态效果、内存不足 8 GB、播放出错或太卡）时，
// 什么都不动，首页保持原来的标题（校训）。
// 不依赖 React：客户端和预览页共用这一份，预览看到的就是产品里的效果。

import { attachScenePlayer, createShuffleBag } from './engine.js'

/** 官方首页标题：ui-conversation 的 HeroShell 渲染为 .<hash>_stack > .<hash>_headline（0.2.2-rc.3，rc.5 未变）。 */
export const HEADLINE = '[class$="_stack"] > [class$="_headline"]'
/** 进入首页后隔多久自动播放。 */
export const AUTOPLAY_DELAY_MS = 1500
/** 内存低于这个数（GB）的电脑不播放动画，首页保持原来的标题。 */
export const MIN_MEMORY_GB = 8

/** 这台机器播放太卡或出过错之后，本次运行不再播放。 */
let unfit = false
/** 各段轮流的次序跨越多次进入首页：相邻两次新会话不会播到同一段。 */
const bags = new Map()

/**
 * 这台电脑适不适合播放。浏览器报告的内存是个约数（封顶 8），报不出来时当作够用。
 * @param {{ deviceMemory?: number }} [device]
 */
export function canAnimate(device = typeof navigator === 'undefined' ? {} : navigator) {
  if (unfit) return false
  return !(typeof device.deviceMemory === 'number' && device.deviceMemory < MIN_MEMORY_GB)
}

export const CSS_ID = '@ustc/tokenworks-hero-scenes'
export const CSS = [
  '.tw-hero-scenes-layer{display:contents}',
  // 墨色：向当前配色的强调色偏一些（跟随「设置 → 通用 → 配色」），浅色外观像蓝图上的墨线，深色外观像暗处的光。
  // 文字墨色登记成 <color> 类型，脚本读到的才是算好的颜色值。
  '@property --tw-hero-code-ink{syntax:"<color>";inherits:false;initial-value:#000}',
  '.tw-hero-scenes-canvas{color:color-mix(in srgb,var(--dsw-alias-state-business-primary,var(--dsw-alias-label-secondary)) 62%,var(--dsw-alias-label-secondary));--tw-hero-code-ink:color-mix(in srgb,var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary)) 55%,var(--dsw-alias-label-primary));z-index:-1;pointer-events:none;opacity:.26;width:100%;height:100%;font-family:var(--ds-font-family-code);display:block;position:absolute;inset:0}',
  // 深色外观下亮点压在暗底上，同样的不透明度显得更淡，所以给得高一些。
  'body[data-ds-dark-theme] .tw-hero-scenes-canvas{opacity:.36}',
  // 标题：隐去快（.6s），回来慢（.9s）。
  `.tw-hero-scenes-layer ${HEADLINE}{transition:filter .9s ease,opacity .9s ease}`,
  `.tw-hero-scenes-layer[data-tw-hero-phase="playing"] ${HEADLINE}{filter:blur(10px);opacity:0;transition-duration:.6s}`,
  `.tw-hero-scenes-layer[data-tw-hero-phase="slogan"] ${HEADLINE}{filter:blur(10px);opacity:0}`,
  // 标语：字距从 .5em 收到 .16em（text-indent 同步变化，保持居中），由虚到实；退场时原路散开。
  '.tw-hero-slogan{position:absolute;z-index:1;display:flex;align-items:center;justify-content:center;pointer-events:none;user-select:none;white-space:nowrap;color:var(--dsw-alias-label-primary);opacity:0;filter:blur(10px);letter-spacing:.5em;text-indent:.5em;transition:opacity .9s ease,filter .9s ease,letter-spacing 1s ease-in,text-indent 1s ease-in}',
  '.tw-hero-slogan[data-visible]{opacity:1;filter:none;letter-spacing:.16em;text-indent:.16em;transition:opacity 1.2s ease,filter 1.2s ease,letter-spacing 1.6s cubic-bezier(.16,1,.3,1),text-indent 1.6s cubic-bezier(.16,1,.3,1)}',
  // 标语里强调的部分（如 iT Works 的 T）用当前配色的强调色；往前收一点字距，让 i 和 T 仍读作一个词。
  '.tw-hero-slogan-accent{color:var(--dsw-alias-state-business-primary,currentColor);font-weight:700;margin-left:-.07em}',
  '.tw-hero-slogan:empty{display:none}',
  '@media (prefers-reduced-motion: reduce){.tw-hero-scenes-layer *,.tw-hero-slogan{transition:none!important}}',
].join('')

export function ensureStyle() {
  if (typeof document === 'undefined') return
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(CSS_ID)}]`) !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = CSS_ID
  tag.dataset.pluginCss = CSS_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
}

/** 与官方一致：点在按钮、输入框、菜单、输入卡片上，或正在选中文字时，不算点空白处。 */
const CONTROLS = 'button, a, input, textarea, select, label, [contenteditable], [role="button"], [role="dialog"], [role="menu"], [role="listbox"], [data-composer-card]'

export function isBlankClick(event) {
  const target = event.target
  const frame = event.currentTarget
  const selection = window.getSelection()
  return event.button === 0 && frame.contains(target) && target.closest(CONTROLS) === null
    && !(selection !== null && !selection.isCollapsed && frame.contains(selection.anchorNode))
}

const uiZh = () => String(document.documentElement.lang || navigator.language || 'zh').toLowerCase().startsWith('zh')

/**
 * 把标语拆成普通段和强调段：标语里用花括号标出强调的部分，如 "i{T} Works" 的 T。
 * @returns {{ text: string, accent: boolean }[]}
 */
export function sloganParts(source) {
  return String(source).split(/\{([^{}]*)\}/).map((text, index) => ({ text, accent: index % 2 === 1 })).filter(part => part.text !== '')
}

function sloganSource(scene, zh) {
  if (!scene?.slogan) return ''
  return (zh ? scene.slogan.zh : scene.slogan.en) || scene.slogan.zh || ''
}

/** 场景标语的文字（不含强调标记）：中文界面用中文，其他语言用英文；没有标语的场景播完直接复原标题。 */
export function sloganOf(scene, zh = uiZh()) {
  return sloganParts(sloganSource(scene, zh)).map(part => part.text).join('')
}

/**
 * 把舞台挂到首页：layer 是包住首页内容的外层（display: contents），canvas 是背景画布，slogan 是标语元素。
 * autoplay 为真时，挂上后隔 AUTOPLAY_DELAY_MS 自动随机播放一段。
 * @param {{ layer: HTMLElement, canvas: HTMLCanvasElement, slogan: HTMLElement, scenes: object[], shuffleCount?: number,
 *   autoplay?: boolean, onPlay?: (scene: string, fill: string) => void }} parts
 */
export function attachHeroStage({ layer, canvas, slogan, scenes, shuffleCount, autoplay = false, onPlay }) {
  let timer = 0
  let disposed = false
  let shown
  const count = Math.min(shuffleCount ?? scenes.length, scenes.length)
  if (!bags.has(count)) bags.set(count, createShuffleBag(count))

  function setPhase(phase) {
    if (phase === 'idle') delete layer.dataset.twHeroPhase
    else layer.dataset.twHeroPhase = phase
  }

  function idle() {
    clearTimeout(timer)
    timer = 0
    shown = undefined
    delete slogan.dataset.visible
    setPhase('idle')
  }

  /** 标题中心到画布顶边的距离（CSS 像素），画面以它为中心；找不到标题时返回 undefined，按估值放。 */
  function headlineCenter() {
    const headline = layer.querySelector(HEADLINE)
    if (headline === null) return undefined
    const box = headline.getBoundingClientRect()
    const frame = canvas.getBoundingClientRect()
    if (box.height === 0 || frame.height === 0) return undefined
    return box.top + box.height / 2 - frame.top
  }

  /** 把标语放到标题的位置，字号字重照搬标题；找不到标题时返回 false。 */
  function place(parts) {
    const headline = layer.querySelector(HEADLINE)
    if (headline === null) return false
    const box = headline.getBoundingClientRect()
    const frame = canvas.getBoundingClientRect()
    if (box.width === 0 || frame.width === 0) return false
    const font = getComputedStyle(headline)
    slogan.replaceChildren(...parts.map(part => {
      if (!part.accent) return document.createTextNode(part.text)
      const accent = document.createElement('span')
      accent.className = 'tw-hero-slogan-accent'
      accent.textContent = part.text
      return accent
    }))
    Object.assign(slogan.style, {
      left: `${box.left - frame.left}px`,
      top: `${box.top - frame.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      fontFamily: font.fontFamily,
      fontSize: font.fontSize,
      fontWeight: font.fontWeight,
      lineHeight: font.lineHeight,
    })
    return true
  }

  /** 画面开始淡出时调用（窗口在后台错过了的话，播完时补上）；同一次播放只生效一次。 */
  function reveal(id) {
    if (disposed || layer.dataset.twHeroPhase !== 'playing') return
    const parts = sloganParts(sloganSource(scenes.find(scene => scene.id === id), uiZh()))
    if (parts.length === 0 || !place(parts)) {
      idle()
      return
    }
    setPhase('slogan')
    // 先读一次样式，让标语以隐藏状态落到新位置，再显示，淡入过渡才会生效。
    // 不用 requestAnimationFrame：窗口在后台时它会被暂停，标语就一直出不来。
    void getComputedStyle(slogan).opacity
    slogan.dataset.visible = ''
    // 标语就留在这里，不再换回标题；窗口大小变了跟着标题的位置挪。
    shown = parts
  }

  const onResize = () => {
    if (shown !== undefined) place(shown)
  }
  addEventListener('resize', onResize)

  const player = attachScenePlayer(canvas, scenes, {
    shuffleCount, onPlay, onOutro: reveal, onEnd: reveal, onCancel: idle, nextScene: bags.get(count),
    onTooSlow: () => { unfit = true },
    anchorY: headlineCenter,
  })

  function play(request) {
    if (!canAnimate()) return undefined
    const scene = player.play(request)
    if (scene === undefined) return undefined
    clearTimeout(timer)
    timer = 0
    shown = undefined
    delete slogan.dataset.visible
    setPhase('playing')
    return scene
  }

  // 自动播放：画布还没排好版时播不了，隔一会儿再试几次。
  if (autoplay) {
    let tries = 0
    const attempt = () => {
      timer = 0
      if (disposed || layer.dataset.twHeroPhase !== undefined) return
      if (play() === undefined && canAnimate() && ++tries < 4) timer = setTimeout(attempt, 1000)
    }
    timer = setTimeout(attempt, AUTOPLAY_DELAY_MS)
  }

  return {
    /** 点空白处时调用；开始播放才隐去标题。不适合播放的电脑上什么都不做。 */
    play,
    /** 定格在某个进度上（预览页用）：标题同样隐去。 */
    still(request) {
      clearTimeout(timer)
      timer = 0
      shown = undefined
      delete slogan.dataset.visible
      const scene = player.still(request)
      if (scene !== undefined) setPhase('playing')
      return scene
    },
    /** 停止播放或解除定格，标题复原。 */
    cancel() {
      player.cancel()
      idle()
    },
    dispose() {
      disposed = true
      removeEventListener('resize', onResize)
      player.dispose()
      idle()
    },
  }
}
