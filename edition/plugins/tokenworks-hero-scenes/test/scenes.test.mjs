import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ARTWORK, FRAME, GRAINS, LAYOUT, createShuffleBag, gridOf, sceneBox, seededRandom } from '../src/engine.js'
import { DRAFT_SCENES, SCENES } from '../src/scenes.js'
import { AUTOPLAY_DELAY_MS, CSS, HEADLINE, MIN_MEMORY_GB, canAnimate, sloganOf, sloganParts } from '../src/stage.js'

const ALL = [...SCENES, ...DRAFT_SCENES]

// 记录绘制调用的假 2D 上下文：方法都是空操作，只检查颜色写法和数值是否有限。
function fakeContext() {
  const colors = new Set()
  const numbers = []
  const target = {}
  const context = new Proxy(target, {
    get(object, key) {
      if (key in object) return object[key]
      if (key === 'createRadialGradient' || key === 'createLinearGradient') {
        return () => ({ addColorStop: (_offset, color) => colors.add(color) })
      }
      return (...args) => {
        for (const value of args) if (typeof value === 'number') numbers.push(value)
      }
    },
    set(object, key, value) {
      // 渐变对象的颜色在 addColorStop 里记录。
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'string') colors.add(value)
      if (typeof value === 'number') numbers.push(value)
      object[key] = value
      return true
    },
  })
  return { context, colors, numbers }
}

test('随产品发布的只有定稿场景，其余留在预览页', () => {
  assert.deepEqual(SCENES.map(scene => scene.id), ['light-source', 'sakura', 'micius', 'jiuzhang', 'hanhai'])
  assert.deepEqual(DRAFT_SCENES.map(scene => scene.id), [])
})

test('定稿场景都有中英文标语；光源的标语是“追光者，逐日人”', () => {
  for (const scene of SCENES) assert.ok(scene.slogan?.zh && scene.slogan?.en, scene.id)
  const light = SCENES.find(scene => scene.id === 'light-source')
  assert.equal(sloganOf(light, true), '追光者，逐日人')
  assert.equal(sloganOf(light, false), 'Chase the light, pursue the sun')
  assert.equal(sloganOf(SCENES.find(scene => scene.id === 'micius'), true), '千里纠缠，星地同心')
  assert.equal(sloganOf(SCENES.find(scene => scene.id === 'hanhai'), true), '承瀚海之辽阔，比星云之光华')
  assert.equal(sloganOf(undefined, true), '')
})

test('樱花的标语是“词元成花，It Works”；标语里花括号标出的部分显示成强调色', () => {
  const sakura = SCENES.find(scene => scene.id === 'sakura')
  assert.equal(sloganOf(sakura, true), '词元成花，It Works')
  assert.equal(sloganOf(sakura, false), 'Tokens in bloom. It Works.')
  assert.deepEqual(sloganParts('i{T} Works'), [
    { text: 'i', accent: false }, { text: 'T', accent: true }, { text: ' Works', accent: false },
  ])
  assert.deepEqual(sloganParts('追光者，逐日人'), [{ text: '追光者，逐日人', accent: false }])
  assert.ok(CSS.includes('.tw-hero-slogan-accent{color:var(--dsw-alias-state-business-primary,'))
})

test('标语只在播完后出现：动画的文字填充里不含标语里的词', () => {
  for (const scene of ALL) {
    if (!scene.slogan) continue
    const words = sloganOf(scene, true).split(/[，,。\s]+/).filter(Boolean)
    for (const phrase of scene.phrases) for (const word of words) assert.ok(!phrase.includes(word), `${scene.id}: ${phrase} 含 ${word}`)
  }
})

test('画法由场景指定：定稿的五段都只用圆点', () => {
  for (const id of ['light-source', 'sakura', 'micius', 'jiuzhang', 'hanhai']) assert.deepEqual(SCENES.find(scene => scene.id === id).fills, ['dots'])
  for (const scene of ALL) for (const fill of scene.fills ?? []) assert.ok(['dots', 'code'].includes(fill), scene.id)
  const engine = readFileSync(new URL('../src/engine.js', import.meta.url), 'utf8')
  assert.match(engine, /fills\[\(fills\.indexOf\(fill\) \+ 1\) % fills\.length\]/)
})

test('每个场景各有唯一 id、中英文名、时长和填充文字', () => {
  assert.equal(new Set(ALL.map(scene => scene.id)).size, ALL.length)
  for (const scene of ALL) {
    assert.ok(scene.name.zh && scene.name.en, scene.id)
    assert.ok(scene.durationMs >= 4000 && scene.durationMs <= 8000, scene.id)
    assert.ok(scene.phrases.length >= 10 && scene.phrases.every(text => typeof text === 'string' && text.length > 0), scene.id)
  }
})

test('每个场景整段都能画完，只用 rgb(半径, 不透明度, 0) 着色，坐标全是有限数', () => {
  for (const scene of ALL) {
    for (const seed of [1, 7, 12345]) {
      const state = scene.setup(seededRandom(seed))
      const { context, colors, numbers } = fakeContext()
      // 深色、浅色两种外观各画一遍。
      for (const dark of [true, false]) for (let frame = 0; frame <= 150; frame++) scene.draw(context, frame / 150 * 0.9999, state, { dark })
      for (const color of colors) assert.match(color, /^rgb\(\d{1,3},\d{1,3},0\)$/, `${scene.id}: ${color}`)
      assert.ok(numbers.every(Number.isFinite), `${scene.id} drew a non-finite value`)
    }
  }
})

test('进入首页自动播放；内存不足 8 GB 的电脑不播放，标语播完后不再换回标题', () => {
  assert.equal(MIN_MEMORY_GB, 8)
  assert.ok(AUTOPLAY_DELAY_MS >= 500 && AUTOPLAY_DELAY_MS <= 5000)
  assert.equal(canAnimate({ deviceMemory: 4 }), false)
  assert.equal(canAnimate({ deviceMemory: 8 }), true)
  assert.equal(canAnimate({}), true)
  const stage = readFileSync(new URL('../src/stage.js', import.meta.url), 'utf8')
  assert.ok(!stage.includes('setTimeout(idle'))
  assert.match(stage, /onTooSlow: \(\) => \{ unfit = true \}/)
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
  assert.match(client, /autoplay: true/)
  const engine = readFileSync(new URL('../src/engine.js', import.meta.url), 'utf8')
  assert.match(engine, /options\.onTooSlow\?\.\(\)/)
})

test('洗牌袋：每轮各场景各出一次，跨轮也不连续重复', () => {
  const next = createShuffleBag(5, seededRandom(3))
  let previous = -1
  for (let round = 0; round < 40; round++) {
    const seen = new Set()
    for (let k = 0; k < 5; k++) {
      const index = next()
      assert.notEqual(index, previous)
      seen.add(index)
      previous = index
    }
    assert.equal(seen.size, 5)
  }
})

test('同一种子得到同样的随机序列', () => {
  const a = seededRandom(42)
  const b = seededRandom(42)
  for (let k = 0; k < 10; k++) assert.equal(a(), b())
})

test('客户端占用 hero.frame 槽位，并与官方一样跳过控件上的点击', () => {
  const client = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8')
  const stage = readFileSync(new URL('../src/stage.js', import.meta.url), 'utf8')
  assert.match(client, /ctx\.slots\.register\(\{ name: 'conversation\.hero\.frame', id: 'ustc-hero-scenes' \}/)
  assert.match(stage, /\[data-composer-card\]/)
})

test('播放和标语阶段都隐去官方首页标题', () => {
  assert.equal(HEADLINE, '[class$="_stack"] > [class$="_headline"]')
  assert.ok(CSS.includes(`[data-tw-hero-phase="playing"] ${HEADLINE}{filter:blur(10px);opacity:0;`))
  assert.ok(CSS.includes(`[data-tw-hero-phase="slogan"] ${HEADLINE}{filter:blur(10px);opacity:0}`))
})

test('墨色跟随配色的强调色，深色外观单独给不透明度', () => {
  assert.ok(CSS.includes('@property --tw-hero-code-ink{syntax:"<color>"'))
  assert.ok(CSS.includes('color:color-mix(in srgb,var(--dsw-alias-state-business-primary,'))
  assert.ok(CSS.includes('body[data-ds-dark-theme] .tw-hero-scenes-canvas{opacity:'))
  assert.ok(!CSS.includes('grayscale'))
})

test('颗粒先细后粗：最粗一档与官方相同（192×108），画面最后 10% 淡出并交叠出标语', () => {
  assert.deepEqual(gridOf(GRAINS.at(-1)), FRAME)
  assert.deepEqual(gridOf(GRAINS[0]), { width: 288, height: 162 })
  assert.ok(GRAINS.every((grain, index) => index === 0 || grain < GRAINS[index - 1]))
  assert.equal(ARTWORK.outro, 0.9)
})

test('发行策略关闭官方鲸鱼条目，发行清单内置本插件', () => {
  const policy = JSON.parse(readFileSync(new URL('../../../desktop/distribution-policy.json', import.meta.url), 'utf8'))
  assert.deepEqual(policy.find(row => row.id === 'ui-brand-official'), { id: 'ui-brand-official', disabled: true })
  const distribution = JSON.parse(readFileSync(new URL('../../../distribution.json', import.meta.url), 'utf8'))
  assert.ok(distribution.plugins.some(plugin => plugin.id === 'tokenworks-hero-scenes' && plugin.name === '@ustc/tokenworks-hero-scenes'))
})

test('画面大小适中：不超过 760 像素宽、保持 192:108、中心对准标题、关键内容在输入框上沿之上', () => {
  // 典型首页（窄窗口、常见、宽屏）：画面不超过 760 像素宽，不超过首页宽的六成（窄窗口除外），中心对准标题。
  for (const [width, height] of [[800, 600], [1000, 750], [1500, 900], [2400, 1300]]) {
    const box = sceneBox(width, height)
    assert.ok(box.width <= LAYOUT.maxWidth && box.width <= height * LAYOUT.heightShare)
    assert.ok(box.width <= Math.max(width * LAYOUT.widthShare, LAYOUT.minWidth))
    assert.equal(Math.round(box.width / box.height * 1000), Math.round(FRAME.width / FRAME.height * 1000))
    assert.equal(box.left + box.width / 2, width / 2)
    assert.ok(Math.abs(box.top + box.height / 2 - height * LAYOUT.centerY) < 1e-9)
    // 场景坐标 y = 71（关键内容的下限）落在标题中心下方不到 115 像素处，也就是输入框上沿之上。
    assert.ok((71 - FRAME.height / 2) / FRAME.height * box.height < 115)
  }
  assert.equal(sceneBox(1000, 750).width, 600)
  assert.equal(sceneBox(1500, 900).width, 760)
  // 量到标题位置时以它为中心（官方首页把标题和输入框作为一组垂直居中，标题比 43% 高），大小不变。
  const measured = sceneBox(1000, 600, LAYOUT, 205)
  assert.equal(measured.top + measured.height / 2, 205)
  assert.equal(measured.width, sceneBox(1000, 600).width)
})
