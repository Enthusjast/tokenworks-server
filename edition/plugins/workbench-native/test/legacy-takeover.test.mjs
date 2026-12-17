import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { legacyShortcutNames, loadLegacyApp, managedEntries, takeOverLegacyInstall } from '../lib/legacy-takeover.js'

const APP_ID = 'cn.edu.ustc.tokenworks'

// 按旧版布局造一个安装目录：发行清单里的程序文件，加上必须保留的数据、配置和用户自己的文件。
async function oldInstall(t, desktop = { appId: APP_ID, shell: 'electron', productName: '词元工坊', releaseName: 'TokenWorks' }) {
  const base = await mkdtemp(join(tmpdir(), 'tw-legacy-')); t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'TokenWorks')
  await mkdir(join(root, 'resources', 'app'), { recursive: true })
  await mkdir(join(root, 'data', 'tokenworks-electron', 'dsh', 'sessions'), { recursive: true })
  await mkdir(join(root, 'config')); await mkdir(join(root, '.eduwork-staging-1'))
  for (const name of ['EduWork-Electron.exe', 'ffmpeg.dll', '.env', 'my-notes.txt']) await writeFile(join(root, name), name)
  await writeFile(join(root, 'resources', 'app', 'eduwork.desktop.json'), JSON.stringify(desktop))
  await writeFile(join(root, 'RELEASE-MANIFEST.json'), JSON.stringify({ files: [{ path: 'EduWork-Electron.exe' }, { path: 'FFmpeg.dll' }, { path: 'resources/app/eduwork.desktop.json' }] }))
  return { base, root }
}

function fakes(root, { running = 0 } = {}) {
  const calls = { shell: [], unregister: 0 }
  let registered = root
  return {
    calls,
    env: { TOKENWORKS_APP_ID: APP_ID, USERPROFILE: '/nonexistent-profile' },
    platform: 'win32',
    uninstallRoot: async () => registered,
    shell: async (script, values) => { calls.shell.push(values); return script.includes('Get-Process') ? String(running) : '2' },
    unregister: async () => { calls.unregister++; registered = null },
  }
}

test('发行清单只给出顶层名称，拒绝越界路径', () => {
  assert.deepEqual([...managedEntries({ files: [{ path: 'A.exe' }, { path: 'resources\\app\\x' }] })].sort(), ['a.exe', 'release-manifest.json', 'resources'])
  for (const bad of [{}, { files: [] }, { files: [{ path: '../x' }] }, { files: [{ path: 'C:/x' }] }, { files: [{ path: '' }] }]) {
    assert.throws(() => managedEntries(bad), /invalid/)
  }
})

test('旧版快捷方式的两种名称', () => {
  assert.deepEqual(legacyShortcutNames({ productName: '词元工坊', releaseName: 'TokenWorks' }), ['词元工坊 TokenWorks.lnk', '词元工坊.lnk'])
  assert.deepEqual(legacyShortcutNames({ productName: 'TokenWorks 词元工坊', releaseName: 'TokenWorks' }), ['TokenWorks 词元工坊.lnk'])
  assert.deepEqual(legacyShortcutNames({ productName: 'a:b', releaseName: '' }), ['a_b.lnk'])
})

test('只删旧程序文件，保留数据、配置和用户文件，最后删登记', async t => {
  const { root } = await oldInstall(t)
  const options = fakes(root), logs = []
  assert.equal(await takeOverLegacyInstall({ ...options, log: line => logs.push(line) }), 'done')
  assert.deepEqual((await readdir(root)).sort(), ['.env', 'config', 'data', 'my-notes.txt'])
  assert.deepEqual(await readdir(join(root, 'data', 'tokenworks-electron', 'dsh')), ['sessions'])
  assert.equal(options.calls.unregister, 1)
  assert.deepEqual(options.calls.shell.at(-1), { TW_ROOT: root, TW_LINKS: '词元工坊 TokenWorks.lnk|词元工坊.lnk' })
  assert.match(logs.at(-1), /entries=5 shortcuts=2/)
  assert.ok(!logs.join('\n').includes(root), '日志里不写路径')
  // 已经接管过：登记没了，什么都不做。
  assert.equal(await takeOverLegacyInstall(options), 'none')
})

test('目录里只剩旧程序文件时连目录一起删掉', async t => {
  const { base, root } = await oldInstall(t)
  for (const name of ['data', 'config', '.env', 'my-notes.txt']) await rm(join(root, name), { recursive: true })
  assert.equal(await takeOverLegacyInstall(fakes(root)), 'done')
  assert.deepEqual(await readdir(base), [])
})

test('开发身份、非 Windows 都不动旧版', async t => {
  const { root } = await oldInstall(t)
  const options = fakes(root)
  assert.equal(await takeOverLegacyInstall({ ...options, env: { ...options.env, TOKENWORKS_APP_ID: 'cn.edu.ustc.tokenworks.dev' } }), 'skipped')
  assert.equal(await takeOverLegacyInstall({ ...options, env: {} }), 'skipped')
  assert.equal(await takeOverLegacyInstall({ ...options, platform: 'darwin' }), 'skipped')
  assert.ok((await readdir(root)).includes('EduWork-Electron.exe'))
  assert.equal(options.calls.unregister, 0)
})

test('旧版还在运行时不删，下次再试', async t => {
  const { root } = await oldInstall(t)
  const options = fakes(root, { running: 1 })
  assert.equal(await takeOverLegacyInstall(options), 'busy')
  assert.ok((await readdir(root)).includes('EduWork-Electron.exe'))
  assert.equal(options.calls.unregister, 0)
})

test('有文件删不掉时保留登记和快捷方式，下次再试', async t => {
  const { root } = await oldInstall(t)
  const options = fakes(root)
  const remove = async path => { if (path.endsWith('ffmpeg.dll')) throw Object.assign(Error('busy'), { code: 'EBUSY' }); await rm(path, { recursive: true, force: true }) }
  assert.equal(await takeOverLegacyInstall({ ...options, remove }), 'partial')
  assert.equal(options.calls.unregister, 0)
  assert.equal(options.calls.shell.length, 1, '只做了运行检查，没有删快捷方式')
  const left = await readdir(root)
  assert.ok(!left.includes('resources') && left.includes('RELEASE-MANIFEST.json'), '应用标识已删，发行清单留到最后')
  assert.equal(await takeOverLegacyInstall(options), 'done', '凭发行清单和接管标记继续')
  assert.deepEqual((await readdir(root)).sort(), ['.env', 'config', 'data', 'my-notes.txt'])
})

test('登记指向的不是旧版词元工坊时什么都不动', async t => {
  for (const desktop of [{ appId: 'cn.edu.ecnu.chatecnu', shell: 'electron', productName: 'ChatECNU' }, { appId: APP_ID, shell: 'tauri', productName: '词元工坊' }]) {
    const { root } = await oldInstall(t, desktop)
    const options = fakes(root)
    assert.equal(await takeOverLegacyInstall(options), 'invalid')
    assert.ok((await readdir(root)).includes('EduWork-Electron.exe'))
    assert.equal(options.calls.shell.length, 0)
  }
  const { root } = await oldInstall(t)
  assert.equal(await loadLegacyApp(root, { USERPROFILE: root }), null, '拒绝用户主目录')
  assert.equal(await loadLegacyApp('relative/path', {}), null)
  await rm(join(root, 'RELEASE-MANIFEST.json'))
  assert.equal(await loadLegacyApp(root, {}), null, '没有发行清单')
})

test('删登记前再次确认登记仍指向这个目录', async t => {
  const { root } = await oldInstall(t)
  const options = fakes(root)
  let queries = 0
  const uninstallRoot = async () => (++queries === 1 ? root : join(root, '..', 'Other'))
  assert.equal(await takeOverLegacyInstall({ ...options, uninstallRoot }), 'done')
  assert.equal(options.calls.unregister, 0)
})
