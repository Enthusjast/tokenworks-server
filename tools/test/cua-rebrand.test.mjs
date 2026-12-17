import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applySourceRebrand, loadMapping, rebrandMsbuild, rebrandPlist, stampAppCast, versionParts } from '../build/cua-rebrand.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const mapping = loadMapping(root)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

test('the mapping is reviewed against the locked official commit', () => {
  const lock = JSON.parse(readFileSync(join(root, 'desktop.lock.json'), 'utf8'))
  assert.equal(mapping.upstreamCommit, lock.commit,
    'After a base bump, check every upstream value in edition/desktop/cua-rebrand.json against the new commit, then update upstreamCommit')
  assert.equal(mapping.plist.find(entry => entry.key === 'CFBundleIdentifier').school, 'cn.edu.ustc.tokenworks.computer-use')
  assert.ok(mapping.plist.filter(entry => entry.key !== 'CFBundleIdentifier').every(entry => entry.school === mapping.displayName))
  assert.equal(mapping.applicationName, 'TokenWorks Computer Use.app')
  assert.deepEqual(mapping.localizations, [
    { language: 'en', displayName: 'TokenWorks Computer Use' },
    { language: 'zh-Hans', displayName: '词元工坊电脑操作', windowsLanguage: 2052 },
  ])
})

const plist = `<dict>
    <key>CFBundleIdentifier</key>
    <string>com.deepseek.harness.computer-use</string>
    <key>CFBundleName</key>
    <string>DSH Computer Use</string>
</dict>`

test('plist values move from the official value to the school value once', () => {
  const entry = mapping.plist.find(row => row.key === 'CFBundleIdentifier')
  const renamed = rebrandPlist(plist, entry)
  assert.match(renamed, /<string>cn\.edu\.ustc\.tokenworks\.computer-use<\/string>/u)
  assert.equal(rebrandPlist(renamed, entry), renamed)
  assert.throws(() => rebrandPlist(plist.replace('com.deepseek.harness.computer-use', 'com.deepseek.other'), entry), /expected upstream/u)
  assert.throws(() => rebrandPlist('<dict></dict>', entry), /0 CFBundleIdentifier entries/u)
})

const csproj = '<Project>\n  <PropertyGroup>\n    <AssemblyName>dsh-cua-windows</AssemblyName>\n    <ApplicationManifest>app.manifest</ApplicationManifest>\n  </PropertyGroup>\n</Project>\n'

test('version properties are added after the assembly name and only once', () => {
  const entry = mapping.msbuild[0]
  const renamed = rebrandMsbuild(csproj, entry, mapping)
  assert.match(renamed, /<AssemblyName>dsh-cua-windows<\/AssemblyName>\n {4}<!-- TokenWorks/u)
  assert.match(renamed, /<Product>TokenWorks Computer Use<\/Product>/u)
  assert.match(renamed, /<AssemblyTitle>TokenWorks Computer Use<\/AssemblyTitle>/u)
  assert.match(renamed, /<Company>中国科学技术大学<\/Company>/u)
  assert.equal(rebrandMsbuild(renamed, entry, mapping), renamed)
  const crlf = csproj.replace(/\n/gu, '\r\n')
  const renamedCrlf = rebrandMsbuild(crlf, entry, mapping)
  assert.ok(!/[^\r]\n/u.test(renamedCrlf), 'CRLF projects keep CRLF')
  assert.equal(rebrandMsbuild(renamedCrlf, entry, mapping), renamedCrlf)
  assert.throws(() => rebrandMsbuild(csproj.replace('<ApplicationManifest>', '<Product>Official</Product><ApplicationManifest>'), entry, mapping), /now sets <Product>/u)
  assert.throws(() => rebrandMsbuild('<Project/>', entry, mapping), /0 ".*" lines/u)
})

test('applying to a checkout rewrites each file and is repeatable', () => {
  const upstream = mkdtempSync(join(tmpdir(), 'cua-rebrand-'))
  try {
    const write = (file, text) => { mkdirSync(dirname(join(upstream, file)), { recursive: true }); writeFileSync(join(upstream, file), text) }
    write(mapping.plist[0].file, plist.replace('</dict>', '    <key>CFBundleDisplayName</key>\n    <string>DSH Computer Use</string>\n</dict>'))
    write(mapping.msbuild[0].file, csproj)
    write(mapping.msbuild[1].file, csproj.replace('dsh-cua-windows', 'dsh-cua-animator'))
    assert.equal(applySourceRebrand(upstream, mapping).length, 5)
    assert.deepEqual(applySourceRebrand(upstream, mapping), [])
    assert.ok(!readFileSync(join(upstream, mapping.plist[0].file), 'utf8').includes('DSH Computer Use'))
    const english = readFileSync(join(upstream, mapping.localizationRoot, 'en.lproj/InfoPlist.strings'), 'utf8')
    assert.match(english, /"CFBundleDisplayName" = "TokenWorks Computer Use";/u)
    assert.match(english, /"CFBundleName" = "TokenWorks Computer Use";/u)
    const strings = readFileSync(join(upstream, mapping.localizationRoot, 'zh-Hans.lproj/InfoPlist.strings'), 'utf8')
    assert.match(strings, /"CFBundleDisplayName" = "词元工坊电脑操作";/u)
    assert.match(strings, /"CFBundleName" = "词元工坊电脑操作";/u)
  } finally { rmSync(upstream, { recursive: true, force: true }) }
})

test('version numbers come from the package version', () => {
  assert.deepEqual(versionParts('0.3.0-rc.2'), [0, 3, 0, 0])
  assert.throws(() => versionParts('next'), /cannot read/u)
})

test('stamping the app-cast helper keeps its build record consistent', async () => {
  const upstream = mkdtempSync(join(tmpdir(), 'cua-stamp-'))
  try {
    const native = join(upstream, 'packages/computer-use/app-cast/native')
    const bin = join(native, 'bin/win32-x64')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(native, '../package.json'), JSON.stringify({ version: '0.3.0-rc.2' }))
    const original = Buffer.from('MZ original helper')
    writeFileSync(join(bin, 'dsh-app-cast-helper.exe'), original)
    writeFileSync(join(bin, 'dsh-app-cast-helper.json'), JSON.stringify({ platform: 'win32-x64', sha256: sha(original), sdk: '1.0.0' }) + '\n')
    const seen = []
    // A stand-in for resedit: appends the strings it was asked to write.
    const ResEdit = {
      NtExecutable: { from: bytes => ({ bytes, generate() { return Buffer.concat([this.bytes, Buffer.from(seen.at(-1))]) } }) },
      NtExecutableResource: { from: () => ({ entries: [], outputResource() {} }) },
      Resource: { VersionInfo: { fromEntries: () => [], createEmpty: () => ({
        setFileVersion() {}, setProductVersion() {}, outputToResourceEntries() {},
        setStringValues(language, values) { seen.push(JSON.stringify({ language, values })) },
      }) } },
    }
    await stampAppCast(bin, { mapping, ResEdit })
    const stamped = readFileSync(join(bin, 'dsh-app-cast-helper.exe'))
    const record = JSON.parse(readFileSync(join(bin, 'dsh-app-cast-helper.json'), 'utf8'))
    assert.deepEqual(record, { platform: 'win32-x64', sha256: sha(stamped), sdk: '1.0.0' })
    assert.deepEqual(JSON.parse(seen[0]).language, { lang: 1033, codepage: 1200 })
    assert.equal(JSON.parse(seen[0]).values.ProductName, 'TokenWorks Computer Use')
    assert.equal(JSON.parse(seen[0]).values.FileVersion, '0.3.0-rc.2')
    assert.deepEqual(JSON.parse(seen[1]).language, { lang: 2052, codepage: 1200 })
    assert.equal(JSON.parse(seen[1]).values.ProductName, '词元工坊电脑操作')
    writeFileSync(join(bin, 'dsh-app-cast-helper.exe'), Buffer.from('MZ unknown'))
    await assert.rejects(stampAppCast(bin, { mapping, ResEdit }), /differs from its build record/u)
  } finally { rmSync(upstream, { recursive: true, force: true }) }
})
