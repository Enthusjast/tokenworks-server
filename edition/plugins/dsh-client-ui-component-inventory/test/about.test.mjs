import assert from 'node:assert/strict'
import test from 'node:test'
import { feedbackURL, visibleComponents } from '../src/client/about.js'

test('feedback shares only public build facts with the public repository for both editions', () => {
  for (const productName of ['EduWork', 'EduWork@ECNU']) {
    const release = { productName, productVersion: '0.3.6-dev.fixture', dshVersion: '0.1.5-rc.2', platform: 'darwin-arm64', path: '/private/user', accessToken: 'private-token', endpoint: 'http://private.internal', logs: 'private-logs' }
    const url = new URL(feedbackURL(release))
    assert.equal(url.origin + url.pathname, 'https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new')
    assert.equal(url.searchParams.get('issue[description]'), `\n\n---\n${productName} 0.3.6-dev.fixture\ndarwin-arm64\nDSH Core 0.1.5-rc.2`)
    assert.doesNotMatch(decodeURIComponent(url.href), /private/)
  }
})

test('old platform receipts remain readable without a duplicate product card', () => {
  const rows = [
    { id: 'desktop-shell', category: 'platform', version: 'product-version' },
    { id: 'dsh-core', category: 'platform', version: 'core-version' },
    { id: 'electron', category: 'runtime', version: 'electron-version' },
    { id: 'python', category: 'runtime', version: 'python-version' },
    { id: 'office-suite', category: 'capability' },
  ]
  const visible = visibleComponents(rows)
  assert.equal(visible.some(row => row.version === 'product-version'), false)
  assert.deepEqual(visible.map(row => row.category), ['runtime', 'runtime', 'runtime', 'capability'])
  assert.equal(rows[1].category, 'platform')
})

test('a distribution feedback tracker receives the same public build facts', () => {
  const release = { productName: '词元工坊', productVersion: '0.2.3', dshVersion: '0.2.0-rc.2', platform: 'win32-x64', feedbackUrl: 'https://git.example.edu/team/product/-/issues/new' }
  const url = new URL(feedbackURL(release))
  assert.equal(url.origin + url.pathname, 'https://git.example.edu/team/product/-/issues/new')
  assert.equal(url.searchParams.get('issue[description]'), '\n\n---\n词元工坊 0.2.3\nwin32-x64\nDSH Core 0.2.0-rc.2')
  assert.equal(feedbackURL({ ...release, feedbackUrl: 'https://git.example.edu/team/product/-/work_items' }), 'https://git.example.edu/team/product/-/work_items')
  assert.match(feedbackURL({ ...release, feedbackUrl: 'javascript:alert(1)' }), /^https:\/\/git\.ustc\.edu\.cn\/wangfeng\/tokenworks\/-\/issues\/new\?/)
})

test('plugin origins group Loader entries by the package that ships them', async () => {
  const { pluginOrigins } = await import('../src/client/about.js')
  const entries = [
    { moduleName: '@deepseek-ai/dsh-tool-bash', enabled: true },
    { moduleName: '@deepseek-ai/dsh-tool-pwsh', enabled: false },
    { moduleName: '@eduwork/dsh-literature/core', enabled: true, meta: { title: 'Literature' } },
    { moduleName: '@eduwork/dsh-literature/arxiv', enabled: true },
    { moduleName: '@chatecnu-work/dsh-tool-browser/search-auto', enabled: true },
    { moduleName: '@ustc/tokenworks-bootstrap', enabled: true },
    { moduleName: '@michengai/dsh-btw', enabled: true },
    { moduleName: 'dsh-cost-meter', enabled: false },
    { moduleName: '@eduwork/user-installed', enabled: true },
    { moduleName: 'cordis:group', enabled: true },
  ]
  const groups = Object.fromEntries(pluginOrigins(entries, {
    builtin: ['@ustc/tokenworks-bootstrap','@eduwork/dsh-literature','@chatecnu-work/dsh-tool-browser'],
    community: [{ name: '@michengai/dsh-btw', version: '0.1.15', repository: 'https://github.com/MichengAI/dsh-btw' }],
  }).map(group => [group.id, group.packages]))
  assert.deepEqual(groups.dsh.map(row => [row.name, row.enabled]), [['@deepseek-ai/dsh-tool-bash', true], ['@deepseek-ai/dsh-tool-pwsh', false]])
  assert.deepEqual(groups.builtin.map(row => [row.name, row.maker, row.entries]), [
    ['@chatecnu-work/dsh-tool-browser', 'edition', 1], ['@eduwork/dsh-literature', 'edition', 2], ['@ustc/tokenworks-bootstrap', 'edition', 1]])
  assert.equal(groups.builtin[1].title, 'Literature')
  assert.deepEqual(groups.community, [{ name: '@michengai/dsh-btw', entries: 1, enabled: true, title: null, bundledTitle: null, version: '0.1.15', repository: 'https://github.com/MichengAI/dsh-btw' }])
  assert.deepEqual(groups.user.map(row => [row.name, row.enabled]), [['@eduwork/user-installed', true], ['dsh-cost-meter', false]])
})

test('a host title that is only the package or module name is ignored, and bundled packages get a display name', async () => {
  const { pluginOrigins, BUNDLED_TITLES } = await import('../src/client/about.js')
  const [, builtin] = pluginOrigins([
    { moduleName: '@eduwork/dsh-mail', enabled: true, meta: { title: '@eduwork/dsh-mail' } },
    { moduleName: '@eduwork/dsh-desktop-pet/desktop-services', enabled: true, meta: { title: '@eduwork/dsh-desktop-pet/desktop-services' } },
    { moduleName: '@eduwork/dsh-desktop-pet', enabled: true, meta: { title: '@eduwork/dsh-desktop-pet' } },
  ], { builtin: ['@eduwork/dsh-mail', '@eduwork/dsh-desktop-pet'] })
  assert.deepEqual(builtin.packages.map(row => [row.name, row.title, row.bundledTitle.zh]), [
    ['@eduwork/dsh-desktop-pet', null, '桌面宠物与通知'], ['@eduwork/dsh-mail', null, '邮件助手']])
  for (const [name, title] of Object.entries(BUNDLED_TITLES)) assert.ok(title.zh && title.en, name)
})

test('every bundled plugin package has a display name, from its own locale or from BUNDLED_TITLES', async () => {
  const { readdirSync, existsSync, readFileSync } = await import('node:fs')
  const { BUNDLED_TITLES } = await import('../src/client/about.js')
  const plugins = new URL('../../', import.meta.url)
  const folders = [...readdirSync(plugins).map(name => new URL(name + '/', plugins)),
    ...readdirSync(new URL('dsh-knowledge-studio/packages/', plugins)).map(name => new URL(`dsh-knowledge-studio/packages/${name}/`, plugins))]
  const missing = []
  for (const folder of folders) {
    if (!existsSync(new URL('package.json', folder))) continue
    const name = JSON.parse(readFileSync(new URL('package.json', folder), 'utf8')).name
    const locale = new URL('locale/zh.json', folder)
    const own = existsSync(locale) && JSON.parse(readFileSync(locale, 'utf8')).meta?.title
    if (!own && !BUNDLED_TITLES[name]) missing.push(name)
  }
  assert.deepEqual(missing, [], '新增随包插件时，在包里加 locale/zh.json 的 meta.title，或在 BUNDLED_TITLES 里登记名称')
})
