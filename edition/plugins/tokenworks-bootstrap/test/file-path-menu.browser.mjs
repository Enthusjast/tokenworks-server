// 右键复制路径的真实浏览器回归：EDUWORK_TEST_RUNTIME 指向含 playwright-core 与 react 的产品 Runtime，
// EDUWORK_TEST_BROWSER 指向 Chromium 可执行文件。文件栏标记照 DSH rc.2 ui-sidebar-files 的 FilesBody。
import { createServer } from 'node:http'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildReactBrowserBundle } from '../../../../tools/test/react-browser-bundle.mjs'
const runtime = process.env.EDUWORK_TEST_RUNTIME
assert.ok(runtime && process.env.EDUWORK_TEST_BROWSER, 'Set EDUWORK_TEST_RUNTIME and EDUWORK_TEST_BROWSER')
const { chromium } = createRequire(runtime + '/package.json')('playwright-core')
const reactBundle = await buildReactBrowserBundle(await mkdtemp(join(tmpdir(), 'tw-bootstrap-react-')), runtime)
const server = createServer(async (req, res) => {
  if (req.url === '/react.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(reactBundle)); return }
  if (req.url === '/client.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(new URL('../lib/client.js', import.meta.url))); return }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(`<html lang="zh-CN"><meta charset="utf-8"><body style="margin:0"><ul>
<li data-files-entry="directory" data-files-path="/workspace/proj/src"><button type="button">src</button></li>
<li data-files-entry="file" data-files-path="/workspace/proj/读我 notes.md"><button type="button"><span>读我 notes.md</span></button></li>
</ul><p id="other">其他区域</p><script src="/react.js"></script><script>
window.__ModuleLoader__={load:({factory})=>window.plugin=factory(name=>name==='react'?React:null)};
</script><script src="/client.js"></script><script>
window.copied=[];window.stop=window.plugin.installFilePathMenu(document,{writeText:t=>{window.copied.push(t)}});
</script></body></html>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ executablePath: process.env.EDUWORK_TEST_BROWSER })
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } })
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const menu = page.locator('[data-tokenworks-file-menu]')
  // 文件行（点在内层 span 上）：出现菜单，复制绝对路径，菜单关闭。
  await page.locator('text=读我 notes.md').click({ button: 'right' })
  await assert.doesNotReject(menu.waitFor())
  assert.equal(await menu.getByRole('menuitem').textContent(), '复制路径')
  await menu.getByRole('menuitem').click()
  assert.deepEqual(await page.evaluate(() => window.copied), ['/workspace/proj/读我 notes.md'])
  assert.equal(await menu.count(), 0)
  // 目录行同样可复制；Esc 关闭。
  await page.locator('text=src').click({ button: 'right' })
  assert.equal(await menu.count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await menu.count(), 0)
  // 文件栏以外不拦截系统右键，也不出现菜单。
  const prevented = await page.evaluate(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.getElementById('other').dispatchEvent(e); return e.defaultPrevented })
  assert.equal(prevented, false)
  assert.equal(await menu.count(), 0)
  // 点菜单外关闭；靠近右下角时菜单留在视口内。
  await page.locator('text=src').click({ button: 'right', position: { x: 5, y: 5 } })
  await page.mouse.click(390, 290)
  assert.equal(await menu.count(), 0)
  await page.evaluate(() => { const li = document.querySelector('[data-files-entry=directory]'); const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 395, clientY: 295 }); li.dispatchEvent(e) })
  const box = await menu.boundingBox()
  assert.ok(box.x + box.width <= 400 && box.y + box.height <= 300, 'menu stays in the viewport')
  // 卸载后不再响应。
  await page.evaluate(() => window.stop())
  assert.equal(await menu.count(), 0)
  await page.locator('text=src').click({ button: 'right' })
  assert.equal(await menu.count(), 0)
  console.log('file path menu: 6 checks passed')
} finally { await browser.close(); server.close() }
