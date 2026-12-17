import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { pageSkin } from './page-skin-fixture.mjs'

// TokenWorks: the page with a skin whose peek has artwork for both sides (oppositeRow); records the
// horizontal scale and the crop row of each draw.
function page() {
  const handlers = {}, scales = [], drawn = [], rows = []
  const element = () => ({ style: {}, hidden: true, textContent: '', className: '', getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 }) })
  // An SVG frame is rasterized first; the raster remembers which file it holds.
  const context = raster => new Proxy({}, { get: (_, name) => name === 'scale' ? x => scales.push(x)
    : name === 'drawImage' ? (image, x, y) => raster ? raster.from = image.src : (drawn.push(image.from ?? image.src), rows.push(y / 208))
    : () => ({ data: [0, 0, 0, 0] }) })
  const canvas = { ...element(), getContext: () => context() }
  Object.assign(globalThis, {
    devicePixelRatio: 1,
    window: { eduworkPet: { on: (name, handler) => { handlers[name] = handler }, ready() {}, interactive() {}, failed: message => { throw new Error(message) } } },
    document: { getElementById: id => id === 'pet' ? canvas : element(), addEventListener() {}, body: {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    fetch: async path => ({ json: async () => {
      const manifest = pageSkin()
      if (path.endsWith('skin.json')) manifest.animations.peek = { sheet: "peek.png", frames: 1, row: 0, oppositeRow: 1, facing: "right" }
      return manifest
    } }),
    Image: class { set src(value) { this.url = value; queueMicrotask(() => this.onload()) } get src() { return this.url } naturalWidth = 192; naturalHeight = 208 },
    OffscreenCanvas: class { getContext() { return context(this) } },
  })
  return { handlers, scales, drawn, rows }
}
const settle = async () => { for (let i = 0; i < 10; i++) { mock.timers.tick(100); await new Promise(resolve => setImmediate(resolve)) } }

test('a skin with opposite artwork turns by switching rows, never by mirroring', async t => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 })
  t.after(() => mock.timers.reset())
  const { handlers, scales, drawn, rows } = page()
  await import('../lib/page/pet.js')
  await handlers.init({ layout: { window: { width: 192, height: 312 }, pet: { x: 0, y: 64, width: 192, height: 208 } }, settings: { sleep: true, bubbles: true }, locale: 'en' })
  await settle()
  handlers.status({ items: [], running: 0, acknowledged: 0 })
  await settle()
  // Tucked on the left, the pet looks right: the drawn row faces that way.
  handlers.placement({ tucked: 'left', bubble: 'above' })
  await settle()
  assert.match(drawn.at(-1), /peek\.png$/)
  assert.deepEqual([scales.at(-1), rows.at(-1)], [1, 0])
  // Tucked on the right, it looks left with the opposite row, unmirrored (lettering stays readable).
  handlers.placement({ tucked: 'right', bubble: 'above' })
  await settle()
  assert.match(drawn.at(-1), /peek\.png$/)
  assert.deepEqual([scales.at(-1), rows.at(-1)], [1, 1])
})
