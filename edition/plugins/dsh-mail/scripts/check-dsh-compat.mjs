import { readFile } from 'node:fs/promises'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
const expectedDsh = '>=0.2.1-rc.2 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0'
const expectedCordis = '>=4.0.5 <=4.2.1'
const dshPeers = [
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-permission-presets',
  '@deepseek-ai/dsh-tools',
]

if (manifest.name !== '@eduwork/dsh-mail' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
  throw new Error(`Expected a versioned @eduwork/dsh-mail package, got ${manifest.name}@${manifest.version}`)
}
for (const name of dshPeers) {
  if (manifest.peerDependencies?.[name] !== expectedDsh) {
    throw new Error(`Expected ${name} peer ${expectedDsh}, got ${manifest.peerDependencies?.[name] ?? '<missing>'}`)
  }
}
const lockRoot = lock.packages?.['']
for (const pkg of [manifest, lockRoot]) {
  if (pkg?.peerDependencies?.['@deepseek-ai/cordis'] !== expectedCordis) {
    throw new Error(`Expected Cordis peer ${expectedCordis} in the package manifest and lockfile`)
  }
}
if (lockRoot?.name !== manifest.name || lockRoot?.version !== manifest.version) {
  throw new Error('package-lock root identity does not match package.json')
}
for (const name of dshPeers) {
  if (lockRoot.peerDependencies?.[name] !== expectedDsh) {
    throw new Error(`package-lock does not pin ${name} to ${expectedDsh}`)
  }
}
const lockText = JSON.stringify(lock)
if (/0\.1\.2-(?:alpha|dev)\./.test(lockText)) {
  throw new Error('package-lock mixes an alpha/dev DSH runtime into the rc.1 baseline')
}

const [hostSource, clientSource, constantsSource, permissionSource, workspaceSource, patchSource] = await Promise.all([
  readFile(new URL('../src/host/index.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/client/index.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/host/constants.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/host/permission.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/host/workspace-files.js', import.meta.url), 'utf8'),
  readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'),
])
if ((await import('../src/host/constants.js')).PASSWORD_REF_NAME !== 'DSH_MAIL_ASSISTANT_PASSWORD') throw new Error('Mail credential ref changed')
const requiredContracts = [
  ['Host export name', hostSource, /export const name = ['"]dsh-mail-assistant['"]/],
  ['settings namespace', constantsSource, /SETTINGS_NAMESPACE = ['"]dsh-mail-assistant['"]/],
  ['credential ref', constantsSource, /MAIL_PASSWORD_REF as PASSWORD_REF_NAME/],
  ['security scope name', hostSource, /name:\s*['"]dsh-mail-assistant:security['"]/],
  ['attachment directory', workspaceSource, /\.dsh-mail-assistant\/attachments/],
  ['live Tool Agent permission seam', permissionSource, /const agent = exec\.agent/],
  ['Session-backed permission preset', permissionSource, /permissionPresets\.current\(agent\.session\)/],
  ['Session workspace cwd', workspaceSource, /exec\.agent\?\.session\?\.header\?\.cwd/],
  ['Client configuration form', clientSource, /configForms\.get\(NS\)/],
  ['Profile row id', patchSource, /id:\s*dsh-mail-assistant/],
]
for (const [label, source, pattern] of requiredContracts) {
  if (!pattern.test(source)) throw new Error(`${label} changed or disappeared`)
}
if (!/readEnabled:\s*false/.test(constantsSource) || !/sendEnabled:\s*false/.test(constantsSource)) {
  throw new Error('Mail read/send defaults must remain disabled')
}
const productionSources = [hostSource, clientSource, permissionSource, workspaceSource].join('\n')
for (const [label, pattern] of [
  ['removed ctx.agent API', /ctx\.agent\b/],
  ['Session persistence handle', /\bSessionHandle\b/],
  ['Agent creation lifecycle', /agentLoop\.create\s*\(/],
  ['subprocess handle', /\bsubprocess\b/i],
]) {
  if (pattern.test(productionSources)) throw new Error(`Mail production path unexpectedly depends on ${label}`)
}

console.log(`Local package identity and exact supported DSH range ${expectedDsh} verified.`)
