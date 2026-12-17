// 工作台背景动画的播放器：点击空白处随机播放一段场景，画成半色调圆点或代码文字。
// 播放方式沿用官方 @deepseek-ai/dsh-client-ui-brand-official 的 PixelWhale（MIT）：
// 场景逐帧画到 192×108 的遮罩画布上，绿色通道是不透明度，红色通道是圆点半径；
// 官方用预烘焙的精灵图，这里改为每帧现场绘制，所以没有图片资源。

/** 场景坐标系：场景按 192×108 作画。 */
export const FRAME = { width: 192, height: 108 }
/**
 * 遮罩画布比场景坐标细的倍数：倍数越大圆点越密越细，每帧要画的点也越多（按面积增长）。
 * 先用细的；连续几帧都画得太慢（老机器）就退到粗的——粗的那档与官方鲸鱼动画的开销相同。
 */
export const GRAINS = [1.5, 1]
/** 一帧超过这么多毫秒算慢；连续这么多帧都慢就降一档。 */
export const SLOW_FRAME_MS = 22
export const SLOW_FRAMES = 5
export const gridOf = grain => ({ width: Math.round(FRAME.width * grain), height: Math.round(FRAME.height * grain) })

export const ARTWORK = {
  activeOpacity: 0.65,
  fontSize: 7,
  frameRate: 24,
  /** 进度到这里画面开始淡出（最后 10%），同时发出 onOutro。 */
  outro: 0.9,
}

/**
 * 画面在首页上的大小：宽取首页宽的 60%，窄窗口不小于 480 像素，但不超过首页高度，最宽 760 像素；
 * 高按 192:108 随宽走。画面中心对准首页标题，标语就落在画面中央。
 * 标题的实际位置由舞台量出来传给 centerY（像素）：官方首页把标题、工作区和输入框作为一组垂直居中，
 * 标题中心在 height / 2 减去约 95 像素处，窗口越矮越靠上（800 高约 38%，600 高约 34%）。
 * 量不到时才按 layout.centerY（43%）估，205 测试包上就因为一直用这个估值，画面偏下。
 * 2026-11-21 前是 min(max(宽×0.94, 720), 高×1.6, 1120)×1.12，最宽约 1254 像素，在工作台上铺满了大半个首页。
 */
export const LAYOUT = { widthShare: 0.6, minWidth: 480, heightShare: 1, maxWidth: 760, centerY: 0.43 }

/** 按首页（画布）的宽高算出画面的宽和左上角位置，单位是 CSS 像素；centerY 是标题中心到画布顶边的距离。 */
export function sceneBox(width, height, layout = LAYOUT, centerY = height * layout.centerY) {
  const sceneWidth = Math.min(Math.max(width * layout.widthShare, layout.minWidth), height * layout.heightShare, layout.maxWidth)
  const sceneHeight = sceneWidth * FRAME.height / FRAME.width
  return { width: sceneWidth, height: sceneHeight, left: (width - sceneWidth) / 2, top: centerY - sceneHeight / 2 }
}

/**
 * 不重复地轮流取场景：一轮里每个场景各出现一次，顺序随机，相邻两轮的衔接处也不重复。
 * @param {number} count 场景个数
 * @param {() => number} random 0..1 随机数
 */
export function createShuffleBag(count, random = Math.random) {
  let bag = []
  let last = -1
  return function next() {
    if (bag.length === 0) {
      bag = Array.from({ length: count }, (_, index) => index)
      for (let index = bag.length - 1; index > 0; index--) {
        const swap = Math.floor(random() * (index + 1))
        ;[bag[index], bag[swap]] = [bag[swap], bag[index]]
      }
      if (count > 1 && bag[bag.length - 1] === last) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]]
    }
    last = bag.pop()
    return last
  }
}

/** 可复现的伪随机数（mulberry32），同一种子每帧得到同样的场景布置。 */
export function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function createCodeFill(phrases, grid) {
  const lettering = document.createElement('canvas')
  const mask = document.createElement('canvas')
  const ink = lettering.getContext('2d')
  const matte = mask.getContext('2d')
  if (ink === null || matte === null) return undefined
  mask.width = grid.width
  mask.height = grid.height
  const alpha = matte.createImageData(grid.width, grid.height)
  return {
    resize(canvas, width) {
      const height = width * FRAME.height / FRAME.width
      const dpr = Math.min(devicePixelRatio, 2)
      lettering.width = Math.ceil(width * dpr)
      lettering.height = Math.ceil(height * dpr)
      ink.setTransform(dpr, 0, 0, dpr, 0, 0)
      const style = getComputedStyle(canvas)
      ink.fillStyle = style.getPropertyValue('--tw-hero-code-ink') || style.color
      ink.font = `500 ${ARTWORK.fontSize}px ${style.fontFamily}`
      ink.textBaseline = 'middle'
      const random = seededRandom(2654435769)
      for (let y = ARTWORK.fontSize; y < height; y += ARTWORK.fontSize * 1.2) {
        for (let x = -random() * ARTWORK.fontSize * 10; x < width;) {
          const text = phrases[Math.floor(random() * phrases.length)]
          ink.globalAlpha = 0.65 + random() * 0.35
          ink.fillText(text, x, y)
          x += ink.measureText(text).width + ARTWORK.fontSize * (0.35 + random() * 0.65)
        }
      }
      ink.globalAlpha = 1
    },
    paint(ctx, pixels, left, top, width, level) {
      for (let index = 0; index < grid.width * grid.height; index++) alpha.data[index * 4 + 3] = pixels[index * 4 + 1]
      matte.putImageData(alpha, 0, 0)
      const height = width * FRAME.height / FRAME.width
      ctx.globalAlpha = level
      ctx.drawImage(lettering, left, top, width, height)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(mask, left, top, width, height)
      ctx.globalCompositeOperation = 'source-over'
    },
    dispose() {
      lettering.width = lettering.height = mask.width = mask.height = 0
    },
  }
}

/** 墨色是不是亮色：在 1×1 画布上涂一下再读回来，不用自己解析各种颜色写法。 */
function isLightInk(color) {
  const probe = document.createElement('canvas')
  probe.width = probe.height = 1
  const context = probe.getContext('2d', { willReadFrequently: true })
  if (context === null) return false
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 127
}

const IDLE = { play: () => undefined, still: () => undefined, cancel: () => {}, dispose: () => {} }

/**
 * 把场景播放器挂到画布上。
 * @param {HTMLCanvasElement} canvas 铺满工作台的背景画布
 * @param {Array<{id: string, durationMs: number, phrases: string[], fills?: Array<'dots' | 'code'>, setup(random: () => number): unknown, draw(g: CanvasRenderingContext2D, progress: number, state: unknown): void}>} scenes
 * @param {{ onPlay?: (scene: string, fill: string) => void, onOutro?: (scene: string) => void, onEnd?: (scene: string) => void, onCancel?: (scene: string) => void, onTooSlow?: () => void, anchorY?: () => number | undefined, nextScene?: () => number, shuffleCount?: number, random?: () => number }} [options]
 * @returns {{ play(request?: { scene?: string, fill?: 'code' | 'dots' }): object | undefined, still(request: object): object | undefined, cancel(): void, dispose(): void }}
 */
export function attachScenePlayer(canvas, scenes, options = {}) {
  const context = canvas.getContext('2d')
  const stage = document.createElement('canvas')
  let level = 0
  let grid = gridOf(GRAINS[level])
  let slow = 0
  stage.width = grid.width
  stage.height = grid.height
  const g = stage.getContext('2d', { willReadFrequently: true })
  if (context === null || g === null || scenes.length === 0) return IDLE
  const ctx = context
  const random = options.random ?? Math.random
  // 随机播放只在前 shuffleCount 个场景里轮流（预览页把设计中的场景排在后面，只能点名播放）。
  // 传入 nextScene 时由外面决定下一段（舞台用它让“不连续重复”跨越多次进入首页）。
  const nextScene = options.nextScene ?? createShuffleBag(Math.min(options.shuffleCount ?? scenes.length, scenes.length), random)
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  let disposed = false
  let visible = true
  let frame = 0
  let layoutFrame = 0
  let last = -Infinity
  let width = 0
  let height = 0
  let sceneWidth = 0
  let left = 0
  let top = 0
  let fill = random() < 0.5 ? 'code' : 'dots'
  let started
  let scene
  let state
  let code
  let codeScene
  let outroSent = false
  let frozen
  /** 交给场景的外观信息：dark 表示墨色比底色亮（深色外观）。 */
  let view = { dark: false }

  const moving = () => !media.matches
  const drawable = () => !disposed && !document.hidden && visible && width > 0 && height > 0

  function clear() {
    ctx.clearRect(0, 0, width, height)
  }

  function stop() {
    cancelAnimationFrame(frame)
    frame = 0
    const interrupted = started !== undefined && scene !== undefined
    started = undefined
    frozen = undefined
    clear()
    if (interrupted && !disposed) options.onCancel?.(scene.id)
  }

  function render(progress) {
    g.setTransform(grid.width / FRAME.width, 0, 0, grid.height / FRAME.height, 0, 0)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-over'
    g.fillStyle = '#000'
    g.fillRect(0, 0, FRAME.width, FRAME.height)
    g.save()
    try {
      scene.draw(g, progress, state, view)
    } finally {
      g.restore()
    }
    return g.getImageData(0, 0, grid.width, grid.height).data
  }

  /** 降到更粗的一档颗粒：遮罩画布和文字遮罩都按新尺寸重建。 */
  function coarsen() {
    if (level >= GRAINS.length - 1) {
      // 最粗的颗粒也跟不上：这台机器不适合播放，停下来并告诉外面以后不要再播。
      slow = 0
      stop()
      options.onTooSlow?.()
      return
    }
    level += 1
    grid = gridOf(GRAINS[level])
    stage.width = grid.width
    stage.height = grid.height
    slow = 0
    if (code !== undefined && codeScene !== undefined) {
      code.dispose()
      code = createCodeFill(codeScene.phrases, grid)
      if (code === undefined) fill = 'dots'
      else code.resize(canvas, sceneWidth)
    }
  }

  function paint(now) {
    const began = performance.now()
    draw(now)
    if (started === undefined || frozen !== undefined) return
    slow = performance.now() - began > SLOW_FRAME_MS ? slow + 1 : 0
    if (slow >= SLOW_FRAMES) coarsen()
  }

  function draw(now) {
    clear()
    if (started === undefined || scene === undefined) return
    const progress = frozen ?? (now - started) / scene.durationMs
    if (frozen === undefined && progress >= ARTWORK.outro && !outroSent) {
      outroSent = true
      options.onOutro?.(scene.id)
    }
    if (progress >= 1) {
      started = undefined
      options.onEnd?.(scene.id)
      return
    }
    let pixels
    try {
      pixels = render(progress)
    } catch (error) {
      console.warn('TokenWorks hero scene failed to draw; home remains usable.', error)
      stop()
      return
    }
    const fade = Math.min(1, progress * 15, (1 - progress) / (1 - ARTWORK.outro))
    if (fill === 'code' && code !== undefined) {
      code.paint(ctx, pixels, left, top, sceneWidth, Math.min(1, ARTWORK.activeOpacity * 1.5) * fade)
      return
    }
    const cell = sceneWidth / grid.width
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const offset = (y * grid.width + x) * 4
        const alpha = pixels[offset + 1] / 255
        if (alpha < 0.015) continue
        ctx.globalAlpha = alpha * ARTWORK.activeOpacity * fade * 0.8
        ctx.beginPath()
        ctx.arc(left + (x + 0.5) * cell, top + (y + 0.5) * cell, pixels[offset] / 255 * cell, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
  }

  function tick(now) {
    frame = 0
    if (!drawable()) return
    if (!moving()) {
      stop()
      return
    }
    if (now - last + 0.5 >= 1000 / ARTWORK.frameRate) {
      paint(now)
      last = now
    }
    if (started !== undefined && frozen === undefined) frame = requestAnimationFrame(tick)
  }

  function resume() {
    cancelAnimationFrame(frame)
    frame = 0
    if (disposed) return
    if (!moving()) {
      stop()
      return
    }
    if (!drawable()) return
    paint(performance.now())
    last = performance.now()
    if (started !== undefined && frozen === undefined) frame = requestAnimationFrame(tick)
  }

  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const dpr = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = getComputedStyle(canvas).color
    view = { dark: isLightInk(ctx.fillStyle) }
    const anchor = options.anchorY?.()
    const box = sceneBox(width, height, LAYOUT, Number.isFinite(anchor) && anchor > 0 && anchor < height ? anchor : undefined)
    sceneWidth = box.width
    left = box.left
    top = box.top
    if (code !== undefined && sceneWidth > 0) code.resize(canvas, sceneWidth)
    resume()
  }

  function scheduleResize() {
    if (disposed || layoutFrame !== 0) return
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0
      resize()
    })
  }

  /**
   * 播放一段。正在播放、系统要求减少动态效果或画布不可见时不播放；传入 id 时播放指定场景（预览页用）。
   * @param {{ scene?: string, fill?: 'code' | 'dots' }} [request]
   * @returns 开始播放的场景；没有播放时返回 undefined
   */
  function prepare(index, request) {
    scene = scenes[index]
    state = scene.setup(seededRandom(request.seed ?? Math.floor(random() * 4294967296)))
    // 画法由场景指定（fills）：只列一种就只用那一种，列两种就每次交替；没写的场景两种交替。
    const fills = scene.fills?.length ? scene.fills : ['dots', 'code']
    if (request.fill !== undefined && fills.includes(request.fill)) fill = request.fill
    else fill = fills[(fills.indexOf(fill) + 1) % fills.length]
    if (fill === 'code' && codeScene !== scene) {
      code?.dispose()
      code = createCodeFill(scene.phrases, grid)
      codeScene = scene
      if (code === undefined) fill = 'dots'
      else code.resize(canvas, sceneWidth)
    }
    options.onPlay?.(scene.id, fill)
    outroSent = false
    started = performance.now()
  }

  function play(request = {}) {
    if (!moving() || !drawable() || started !== undefined) return undefined
    const index = request.scene === undefined ? nextScene() : scenes.findIndex(item => item.id === request.scene)
    if (index < 0) return undefined
    // 标题可能在画布大小不变时挪了位置（工作区一行出现或消失），开播前重新量一次。
    resize()
    prepare(index, request)
    resume()
    return scene
  }

  /**
   * 定格：把指定场景停在给定进度上（设计时对比外观用，产品里不调用）。cancel 或再次 still 解除；随外观、尺寸变化重画。
   * @param {{ scene: string, progress: number, fill?: 'code' | 'dots', seed?: number }} request
   */
  function still(request) {
    const index = scenes.findIndex(item => item.id === request.scene)
    if (index < 0 || !drawable()) return undefined
    if (started !== undefined) stop()
    prepare(index, { seed: 7, ...request })
    frozen = Math.min(0.9999, Math.max(0, request.progress))
    resume()
    return scene
  }

  const sizeObserver = new ResizeObserver(scheduleResize)
  const visibilityObserver = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false
    resume()
  })
  const themeObserver = new MutationObserver(scheduleResize)
  sizeObserver.observe(canvas)
  visibilityObserver.observe(canvas)
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source', 'data-tw-skin', 'style'] })
  document.addEventListener('visibilitychange', resume)
  media.addEventListener('change', resume)
  resize()

  return {
    play,
    still,
    /** 立即停止当前播放并清空画布；正在播放时触发 onCancel，不触发 onEnd。 */
    cancel: stop,
    dispose() {
      disposed = true
      stop()
      cancelAnimationFrame(layoutFrame)
      layoutFrame = 0
      code?.dispose()
      code = undefined
      sizeObserver.disconnect()
      visibilityObserver.disconnect()
      themeObserver.disconnect()
      document.removeEventListener('visibilitychange', resume)
      media.removeEventListener('change', resume)
    },
  }
}
