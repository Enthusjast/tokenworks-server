import test from 'node:test'
import assert from 'node:assert/strict'
import { COVER_ID, installSigninCover } from '../src/client/signin-cover.js'

// 只模拟用到的几个 DOM 方法。
function fakeDocument() {
  const node = parent => {
    const element = { attributes: {}, parent, children: [], textContent: '', id: '' }
    element.append = child => { child.parent = element; element.children.push(child) }
    element.remove = () => { if (element.parent) element.parent.children = element.parent.children.filter(child => child !== element); element.parent = undefined }
    element.setAttribute = (name, value) => { element.attributes[name] = value }
    return element
  }
  return { head: node(), body: node(), createElement: tag => Object.assign(node(), { tag }) }
}

test('遮盖在进度页之后显示，撤掉后不留东西，可重复撤', () => {
  const doc = fakeDocument()
  const timers = []
  const release = installSigninCover(doc, { setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimer: id => { timers[id - 1].cleared = true } })
  const [cover] = doc.body.children, [style] = doc.head.children
  assert.equal(cover.id, COVER_ID)
  assert.equal(cover.attributes['aria-hidden'], 'true')
  assert.match(style.textContent, /body:has\(\[data-dsh-boot\]\) #dsh-oidc-signin-cover\{display:none\}/)
  assert.match(style.textContent, /z-index:9999/, '低于登录框的 10000')
  assert.equal(timers[0].ms, 15000)
  release(); release()
  assert.deepEqual(doc.body.children, [])
  assert.deepEqual(doc.head.children, [])
  assert.ok(timers[0].cleared)
})

test('超时后自动撤掉，不会卡住界面', () => {
  const doc = fakeDocument()
  let fire
  installSigninCover(doc, { timeout: 5, setTimer: fn => { fire = fn; return 1 }, clearTimer: () => {} })
  assert.equal(doc.body.children.length, 1)
  fire()
  assert.equal(doc.body.children.length, 0)
})

test('没有 document 时什么都不做', () => {
  assert.equal(typeof installSigninCover(undefined), 'function')
  assert.doesNotThrow(() => installSigninCover({})())
})
