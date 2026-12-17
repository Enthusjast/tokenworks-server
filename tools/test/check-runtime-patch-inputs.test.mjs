import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPins, collectPins, completenessProblems, runRehearsal } from '../build/check-runtime-patch-inputs.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

// 已知基线（2026-12-15，dev=ff1e7abf）：补丁脚本调整钉时，这里要求有意识地同步更新。
const BASELINE = {
  '@michengai/dsh-archive-manager:lib/client.js': 'cfda6caaf3c289461d40163e1c6de30db6715993dd3658a425afd7ce56d3c6c4',
  '@michengai/dsh-archive-manager:lib/index.js': '5a9b61cb5acd5244821de7c08e142476763413699efe70bf40b864717cbd5c27',
  '@michengai/dsh-archive-manager:lib/session-move.js': '80a548c9b51eb18a6c99094909fd8d18dff1614055e3266329b748cf63da3da4',
  '@michengai/dsh-archive-manager:lib/workspace.js': 'a7ad2dc1553cd473ecb60b9096bd7f57efd221eb38174c7b003a7081ddc89f5c',
  '@michengai/dsh-archive-manager:lib/session-lifecycle.js': 'a2ba05f8097d20d567b5ec04bee4e2c5b1156f4033787b364af3a3262e99b29b',
  '@michengai/dsh-archive-manager:lib/archive-organizer.js': 'ed3f463894998ffbdc3ded03c57483751ffd01abb7ab4166f6811fcdb00ede6b',
  '@michengai/dsh-btw:lib/client.js': '53d23f47827628f7c2796c0199a5e67f7808de6c98be4b3db5e2d39f22d81bfc',
  '@michengai/dsh-btw:lib/index.js': '6f16a8f6d9c5ac214221d1093f31f2ff98b8ac41e139a14da4401bae847aec06',
  '@remotion/renderer:dist/get-port.js': 'd9359929eb9238bb055d64dc6002ff636ac12b63d7f6aedde6dd8b6e0c77389c',
  '@remotion/renderer:dist/port-config.js': 'a49a03c0844885280b93643a399729b3d4b6024c60fd2403a05977beec93d7eb',
  'dsh-rewind-plugin:lib/client.js': '0a711715e2c25c2de1efbc512c6e0521535688643e13b88cc5316b9b0435ec51',
  'dsh-rewind-plugin:lib/index.js': '58c1e76e85ec4b0dfac92f988824edec0cbc332bb3031d5e7308791d6e6e77c2',
}

test('collected pins equal the known baseline exactly', () => {
  const pins = collectPins(root)
  const byKey = new Map(pins.map(pin => [`${pin.package}:${pin.file}`, pin]))
  assert.deepEqual([...byKey.keys()].sort(), Object.keys(BASELINE).sort())
  for (const [key, expected] of Object.entries(BASELINE)) assert.equal(byKey.get(key).expected, expected)
})

test('checkout files satisfy every pin and no JS check pins a hash', () => {
  const pins = collectPins(root)
  assert.deepEqual(checkPins(root, pins), [])
  assert.deepEqual(completenessProblems(root), [])
})

test('a drifted pinned file is reported with expected and actual hashes', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'patch-input-tampered-'))
  try {
    // collectPins 从根里的补丁目录读钉，插件目录连同 patches/ 一起复制。
    for (const plugin of ['dsh-btw', 'dsh-archive-manager', 'dsh-rewind'])
      cpSync(join(root, 'edition/plugins', plugin), join(temporary, 'edition/plugins', plugin), { recursive: true })
    const remotion = 'edition/plugins/dsh-knowledge-studio/packages/artifact-services/patches'
    cpSync(join(root, remotion), join(temporary, remotion), { recursive: true })
    const target = join(temporary, 'edition/plugins/dsh-rewind/lib/index.js')
    writeFileSync(target, readFileSync(target, 'utf8') + '\n// drift')
    const problems = checkPins(temporary, collectPins(temporary))
    assert.equal(problems.length, 1)
    assert.match(problems[0], /dsh-rewind-plugin lib\/index\.js/)
    assert.match(problems[0], /58c1e76e85ec4b0dfac92f988824edec0cbc332bb3031d5e7308791d6e6e77c2/)
    assert.match(problems[0], /actual   sha256/)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})

test('patch rehearsal applies the real scripts to temporary copies in the build-campus order', async () => {
  const results = await runRehearsal(root)
  assert.deepEqual(results.map(result => result.script), [
    'edition/plugins/dsh-btw/patches',
    'edition/plugins/dsh-archive-manager/patches',
    'edition/plugins/dsh-rewind/patches',
  ])
  for (const result of results) assert.equal(result.ok, true, `${result.script}: ${result.message}`)
})

test('rehearsal failures are captured per script without stopping the others', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'patch-input-rehearsal-'))
  try {
    for (const plugin of ['dsh-btw', 'dsh-archive-manager', 'dsh-rewind'])
      cpSync(join(root, 'edition/plugins', plugin), join(temporary, 'edition/plugins', plugin), { recursive: true })
    const target = join(temporary, 'edition/plugins/dsh-btw/lib/index.js')
    writeFileSync(target, readFileSync(target, 'utf8') + '\n// drift')
    const results = await runRehearsal(temporary)
    const btw = results.find(result => result.script === 'edition/plugins/dsh-btw/patches')
    assert.equal(btw.ok, false)
    assert.match(btw.message, /@michengai\/dsh-btw@1\.4\.7\) lib\/index\.js: input changed/)
    for (const result of results.filter(result => result !== btw)) assert.equal(result.ok, true, result.message)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})

test('a package version the patches were not reviewed against is refused by the rehearsal', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'patch-input-version-'))
  try {
    for (const plugin of ['dsh-btw', 'dsh-archive-manager', 'dsh-rewind'])
      cpSync(join(root, 'edition/plugins', plugin), join(temporary, 'edition/plugins', plugin), { recursive: true })
    const manifest = join(temporary, 'edition/plugins/dsh-rewind/package.json')
    const manifestSource = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, manifestSource.replace(/"version":\s*"[^"]+"/, '"version": "0.0.1"'))
    const results = await runRehearsal(temporary)
    const rewind = results.find(result => result.script === 'edition/plugins/dsh-rewind/patches')
    assert.equal(rewind.ok, false)
    assert.match(rewind.message, /written for dsh-rewind-plugin@0\.28\.0, found dsh-rewind-plugin@0\.0\.1/)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})
