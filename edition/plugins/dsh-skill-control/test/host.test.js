import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

// Run the actual Cordis plugin scope. Calling apply(rootContext) directly skips
// scoped dependency lifetime and cannot verify consumer unload behavior.
const runtime = resolve(import.meta.dirname, '../../../..')
const [{ Context, Service }, { SkillRegistry }, { CredentialProvider, credentialRef }, skillSettings, skillControl] = await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-skill'),
  import('@deepseek-ai/dsh-credentials'), import('../../dsh-skill-settings/lib/index.js'), import('../lib/index.js'),
])

class MemorySettings extends Service {
  constructor(ctx) { super(ctx,'settings'); this.document = { 'chatecnu-skills': { disabled: [], enabled: [], defaultDisabled: [] } } }
  get writable() { return true }
  async load() { return structuredClone(this.document) }
  async persist(ns, section) { this.document[String(ns)] = structuredClone(section) }
  register(ns,_schema,{base}={}) {this.document[String(ns)]??=structuredClone(base??{});return ()=>{}}
  get(ns) {return this.document[String(ns)]}
  describe() {return Object.entries(this.document).map(([ns,value])=>({ns,value}))}
  async update(ns,patch) {this.document[String(ns)]={...this.document[String(ns)],...patch};this.ctx.emit('settings/document-updated',ns,1)}
}
class MemoryCredentials extends CredentialProvider {
  constructor(ctx) { super(ctx); this.refs = new Set() }
  async resolve(ref) { return this.refs.has(String(ref)) ? { value: 'synthetic', source: 'memory' } : undefined }
  async describe(ref) { return { configured: this.refs.has(String(ref)), source: 'memory', writable: true } }
  async set(ref) { this.refs.add(String(ref)); this.notifyUpdated(ref) }
  async unset(ref) { this.refs.delete(String(ref)); this.notifyUpdated(ref) }
}

async function eventually(read, expected) {
  let actual
  for (let attempt = 0; attempt < 40; attempt++) {
    actual = await read()
    if (JSON.stringify(actual) === JSON.stringify(expected)) return
    await delay(10)
  }
  assert.deepEqual(actual, expected)
}

test('real Host follows filesystem writes, optional Shared attachment, authorization changes and unload', async () => {
  const marker = JSON.parse(await readFile(join(runtime, 'node_modules/@deepseek-ai/dsh-skill/package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(join(runtime, 'desktop.lock.json'), 'utf8'))
  assert.equal(marker.version, lock.version, 'This regression must run on the pinned official Host')
  const root = await mkdtemp(join(tmpdir(), 'eduwork-skill-host-'))
  const previous = { home: process.env.DSH_HOME, agents: process.env.DSH_AGENTS_HOME }
  process.env.DSH_HOME = join(root, 'home')
  process.env.DSH_AGENTS_HOME = join(root, 'agents')
  const ctx = new Context()
  ctx.provide('profileContext', { home: join(root, 'home') })
  let imageCalls = 0
  let available = false
  let deferred
  class SharedFixture extends Service {
    officeProvider(delegate) {return {name:delegate.name,list:options=>delegate.list(options),async get(candidate,options){
      const skill=await delegate.get(candidate,options)
      return candidate.source==='bundled'&&skill?.name==='artifact-documents'?{...skill,content:'Shared official workflow\n'+skill.content}:skill
    }}}
    constructor(scope) {
      super(scope, 'artifactServices')
      this.images = { list: async () => {
        imageCalls += 1
        if (deferred) return deferred.promise
        return [{ id: 'generic-fixture', available }]
      } }
    }
  }
  try {
    const skills = join(root, 'skills')
    for (const [name, metadata] of [
      ['artifact-documents', ''], ['knowledge-studio', ''],
      ['artifact-images', 'metadata:\n  artifact:\n    capability: image-generation\n'],
      ['institution-search', 'metadata:\n  chatecnu:\n    credentialRef: TEST_INSTITUTION_KEY\n'],
    ]) {
      const directory = join(skills, name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: Synthetic ${name} lifecycle fixture.\n${metadata}---\nTest fixture only.\n`)
    }
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(MemorySettings)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(skillSettings)
    const controlled = ctx.plugin(skillControl, { skillDir: skills })
    await controlled
    const names = async () => (await ctx.skills.list({ cwd: root })).map(row => row.name).sort()
    const publicOnly = ['artifact-documents', 'knowledge-studio']
    const withImage = ['artifact-documents', 'artifact-images', 'knowledge-studio']
    const all = ['artifact-documents', 'artifact-images', 'institution-search', 'knowledge-studio']
    await eventually(names, publicOnly) // Public products need no Shared package.
    assert.ok(!(await ctx.skills.get('artifact-documents',{cwd:root})).content.includes('Shared official workflow'))
    let invalidations = 0
    ctx.on('skills/change', () => { invalidations++ })
    const document = join(skills, 'artifact-documents/SKILL.md')
    const observed = (path, actor) => ctx.emit('fs/observed', { displayPath: path }, { kind: 'present', version: 'synthetic' }, actor)
    for (const name of ['write', 'edit']) {
      await writeFile(document, `---\nname: artifact-documents\ndescription: Updated by ${name}\n---\nUpdated workflow\n`)
      const before = invalidations
      for (const actor of [undefined, {}, { name: 'read' }]) observed(document, actor)
      observed(join(root, 'outside.txt'), { name })
      assert.equal(invalidations, before)
      observed(document, { name })
      assert.equal(invalidations, before + 1, 'Host writes invalidate immediately, without waiting for the filesystem watcher')
      assert.equal((await ctx.skills.list({ cwd: root })).find(skill => skill.name === 'artifact-documents').description, `Updated by ${name}`)
    }

    let shared = ctx.plugin(SharedFixture)
    await shared
    await eventually(names, publicOnly)
    assert.match((await ctx.skills.get('artifact-documents',{cwd:root})).content,/Shared official workflow/)
    available = true
    ctx.emit('artifact-services/images-changed')
    await eventually(names, withImage) // An already cached catalog follows live provider readiness.
    assert.ok(imageCalls > 0)

    await ctx.credentials.set(credentialRef('TEST_INSTITUTION_KEY'), 'synthetic')
    await eventually(names, all)
    await ctx.settings.update(skillSettings.SETTINGS_NAMESPACE, { disabled: ['ecnu-imagegen'] })
    await eventually(names, ['artifact-documents', 'institution-search', 'knowledge-studio'])
    await ctx.settings.update(skillSettings.SETTINGS_NAMESPACE, { disabled: [] })
    await eventually(names, all)

    available = false
    ctx.emit('artifact-services/images-changed')
    await eventually(names, ['artifact-documents', 'institution-search', 'knowledge-studio'])
    await ctx.credentials.unset(credentialRef('TEST_INSTITUTION_KEY'))
    await eventually(names, publicOnly)
    available = true
    ctx.emit('artifact-services/images-changed')
    await eventually(names, withImage)

    await shared.dispose()
    await eventually(names, publicOnly) // Detaching the optional service invalidates cached visibility.
    assert.ok(!(await ctx.skills.get('artifact-documents',{cwd:root})).content.includes('Shared official workflow'))
    shared = ctx.plugin(SharedFixture)
    await shared
    await eventually(names, withImage) // Reattaching does not need a synthetic change event.

    // A pending old-provider response must not resurrect the image skill after
    // its service has disappeared, even when it completes with available:true.
    deferred = Promise.withResolvers()
    const before = imageCalls
    ctx.emit('artifact-services/images-changed')
    const inFlight = names()
    await eventually(async () => imageCalls > before, true)
    await shared.dispose()
    deferred.resolve([{ id: 'stale-fixture', available: true }])
    assert.deepEqual(await inFlight, publicOnly)
    deferred = undefined
    await eventually(names, publicOnly)
    // A user's project skill wins intact, even when it has the product name, once the user allows it (audit A4).
    const custom=join(root,'.dsh/skills/artifact-documents')
    await mkdir(custom,{recursive:true})
    await writeFile(join(custom,'SKILL.md'),'---\nname: artifact-documents\ndescription: Project override\n---\nProject-specific workflow\n')
    shared=ctx.plugin(SharedFixture);await shared
    observed(join(custom,'SKILL.md'),{name:'write'})
    assert.ok(!(await ctx.skills.get('artifact-documents',{cwd:root})).content.includes('Project-specific workflow'), 'Not allowed yet')
    const {WorkspaceSkillApprovals,approvalStorePath,skillFingerprint}=await import('../lib/workspace-approval.js')
    await new WorkspaceSkillApprovals(approvalStorePath(join(root,'home'))).allow(root,[{name:'artifact-documents',sha256:await skillFingerprint(join(custom,'SKILL.md'),custom)}])
    ctx.emit(skillControl.WORKSPACE_SKILLS_DECIDED)
    await eventually(async()=> (await ctx.skills.get('artifact-documents',{cwd:root}))?.content,'Project-specific workflow')
    await controlled.dispose()
    assert.deepEqual(await names(), [])
    console.log(JSON.stringify({ dshVersion: marker.version, optionalServiceLifecycle: true, imageCalls }))
  } finally {
    await ctx.fiber.dispose()
    if (previous.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous.home
    if (previous.agents === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previous.agents
    const target = resolve(root)
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('eduwork-skill-host-'))
    await rm(target, { recursive: true, force: true })
  }
})



for (const bindURL of [false, true]) test(`real skill registry follows ${bindURL ? 'endpoint' : 'account'} authorization and login events without requiring the old shared key`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'eduwork-skill-binding-'))
  const ctx = new Context()
  ctx.provide('profileContext', { home: join(root, 'home') })
  let matching = false
  try {
    const skills = join(root, 'skills'), directory = join(skills, 'institution-search')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), '---\nname: institution-search\ndescription: Synthetic binding check.\nmetadata:\n  eduwork:\n    credentialRef: EDUWORK_API_KEY\n    oidcProfileId: campus-a\n' + (bindURL ? '    runtimeBaseURL: https://a.example/v1\n' : '') + '---\nSynthetic only.\n')
    await ctx.plugin(SkillRegistry); await ctx.plugin(MemorySettings); await ctx.plugin(MemoryCredentials); await ctx.plugin(skillSettings)
    ctx.provide('oidcAccounts', { modelAuthorization: async (id, expectedBaseURL) => {
      assert.equal(bindURL, true)
      assert.equal(id, 'campus-a')
      assert.equal(expectedBaseURL, 'https://a.example/v1')
      return matching
    }, status: async id => {
      assert.equal(bindURL, false)
      assert.equal(id, 'campus-a')
      return { profileID: id, state: matching ? 'connected' : 'signed_out', credentialReady: matching }
    } })
    await ctx.plugin(skillControl, { skillDir: skills })
    const names = async () => (await ctx.skills.list({ cwd: root })).filter(row => row.name === 'institution-search').map(row => row.name)
    await ctx.credentials.set(credentialRef('EDUWORK_API_KEY'), 'unrelated')
    await eventually(names, [])
    matching = true
    ctx.emit('oidc/accounts-changed', { profileID: 'campus-a', state: 'connected' })
    await eventually(names, ['institution-search'])
    matching = false
    ctx.emit('oidc/accounts-changed', { profileID: 'campus-a', state: 'signed_out' })
    await eventually(names, [])
  } finally {
    await ctx.fiber.dispose()
    const target = resolve(root)
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('eduwork-skill-binding-'))
    await rm(target, { recursive: true, force: true })
  }
})

test('real skill registry keeps workspace skills out until the user allows them (audit A4)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tw-workspace-skill-host-'))
  const home = join(root, 'home'), project = join(root, 'project'), bundled = join(root, 'skills')
  const previous = { home: process.env.DSH_HOME, agents: process.env.DSH_AGENTS_HOME }
  process.env.DSH_HOME = home
  process.env.DSH_AGENTS_HOME = join(root, 'agents')
  const ctx = new Context()
  ctx.provide('profileContext', { home })
  const write = async (directory, name, description) => {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nSynthetic only.\n`)
    return join(directory, 'SKILL.md')
  }
  try {
    const { WorkspaceSkillApprovals, approvalStorePath, invalidateWorkspaceCatalogs } = await import('../lib/workspace-approval.js')
    const { scanWorkspaceSkills } = await import('../lib/workspace-scan.js')
    await write(join(bundled, 'artifact-documents'), 'artifact-documents', 'Bundled workflow.')
    await mkdir(join(project, '.git'), { recursive: true })
    await write(join(project, '.dsh', 'skills', 'artifact-documents'), 'artifact-documents', 'Workspace override.')
    const grader = await write(join(project, '.agents', 'skills', 'grader'), 'grader', 'Workspace grader.')
    await ctx.plugin(SkillRegistry); await ctx.plugin(MemorySettings); await ctx.plugin(MemoryCredentials); await ctx.plugin(skillSettings)
    await ctx.plugin(skillControl, { skillDir: bundled })
    const view = async () => (await ctx.skills.list({ cwd: project })).map(row => `${row.name}:${row.description}`).sort()
    await eventually(view, ['artifact-documents:Bundled workflow.'])

    const scanned = await scanWorkspaceSkills(ctx, { cwd: project, home, bundledSkillDir: bundled })
    assert.deepEqual(scanned.skills.filter(skill => !skill.allowed).map(skill => [skill.name, skill.shadows]).sort(),
      [['artifact-documents', true], ['grader', false]])
    const pending = scanned.skills.find(skill => skill.name === 'grader')
    assert.equal(pending.projectRoot, project)

    await new WorkspaceSkillApprovals(approvalStorePath(home)).allow(project, [{ name: 'grader', sha256: pending.sha256 }])
    // The direct refresh path alone must be enough (the event may not reach preset scopes).
    assert.ok(invalidateWorkspaceCatalogs() >= 1)
    await eventually(view, ['artifact-documents:Bundled workflow.', 'grader:Workspace grader.'])

    // A script beside SKILL.md changes after approval: out again.
    const script = join(project, '.agents', 'skills', 'grader', 'grade.py')
    await writeFile(script, 'print(1)\n')
    ctx.emit('fs/observed', { displayPath: script }, { kind: 'present', version: 'synthetic' }, { name: 'write' })
    await eventually(view, ['artifact-documents:Bundled workflow.'])
    const rescanned = (await scanWorkspaceSkills(ctx, { cwd: project, home, bundledSkillDir: bundled })).skills.find(skill => skill.name === 'grader')
    await new WorkspaceSkillApprovals(approvalStorePath(home)).allow(project, [{ name: 'grader', sha256: rescanned.sha256 }])
    ctx.emit(skillControl.WORKSPACE_SKILLS_DECIDED)
    await eventually(view, ['artifact-documents:Bundled workflow.', 'grader:Workspace grader.'])

    // Changed outside the app (no fs/observed, catalog still cached): loading the skill rechecks and refuses it.
    await writeFile(script, 'print(2)\n')
    assert.equal(await ctx.skills.get('grader', { cwd: project }), undefined)
    await eventually(view, ['artifact-documents:Bundled workflow.'])
    const again = (await scanWorkspaceSkills(ctx, { cwd: project, home, bundledSkillDir: bundled })).skills.find(skill => skill.name === 'grader')
    await new WorkspaceSkillApprovals(approvalStorePath(home)).allow(project, [{ name: 'grader', sha256: again.sha256 }])
    invalidateWorkspaceCatalogs()
    await eventually(view, ['artifact-documents:Bundled workflow.', 'grader:Workspace grader.'])
    assert.match((await ctx.skills.get('grader', { cwd: project })).content, /Synthetic only/)

    // Edited after approval: out again until the user allows the new content.
    await writeFile(grader, '---\nname: grader\ndescription: Edited grader.\n---\nSynthetic only.\n')
    ctx.emit('fs/observed', { displayPath: grader }, { kind: 'present', version: 'synthetic' }, { name: 'write' })
    await eventually(view, ['artifact-documents:Bundled workflow.'])
  } finally {
    await ctx.fiber.dispose()
    if (previous.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous.home
    if (previous.agents === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previous.agents
    const target = resolve(root)
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('tw-workspace-skill-host-'))
    await rm(target, { recursive: true, force: true })
  }
})
