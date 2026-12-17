import { credentialRef } from '@deepseek-ai/dsh-credentials'
import z from '@deepseek-ai/schemastery'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { SETTINGS_NAMESPACE } from '@chatecnu-work/dsh-skill-settings-native'
import { WorkspaceSkillApprovals, approvalStorePath, gateObservation, gateWorkspaceCandidates, insideWorkspaceSkillRoot, registerWorkspaceCatalog } from './workspace-approval.js'
import { effectiveDisabled, filterObservation, requiredCapability, requiredCredential, requiredAccountBinding, accountBindingKey, accountBindingAvailable } from './core.js'

export const name = 'skill-control-native'
export const inject = ['skills', 'credentials', 'settings', 'profileContext']
export { SETTINGS_NAMESPACE }
// 工作区技能的允许记录改了以后，各个预设里的本插件都要让技能目录失效（tokenworks-desktop 发出）。
export const WORKSPACE_SKILLS_DECIDED = 'tokenworks/workspace-skills-decided'

export const Config = z.object({
  skillDir: z.string(), providerName: z.string().min(1).default('filesystem'),
  includeDefaultRoots: z.boolean().default(true), customSkillDirs: z.array(z.string()).default([]),
  watch: z.boolean().default(true),
})

export function apply(ctx, config) {
  let invalidate = () => {}
  let imageSource
  let filesystem
  let officeFilesystem
  const settingsSource = () => {
    const descriptor = ctx.settings.describe().find(row => row.ns === SETTINGS_NAMESPACE)
    if (!descriptor) throw new Error('The bundled skill settings entry is unavailable')
    return descriptor.value
  }
  // 工作区技能先经用户允许才进目录（审计 A4，workspace-approval.js）。用户自己的技能目录不受影响。
  const approvals = new WorkspaceSkillApprovals(approvalStorePath(ctx.profileContext.home))
  const trustedDirs = [join(ctx.profileContext.home, 'skills'), join(process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'), 'skills')]
  const skillDir = (config.skillDir ?? fileURLToPath(new URL('./skills/', import.meta.resolve('@ustc/tokenworks-desktop/package.json'))))
    .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')

  ctx.skills.registerProvider((control) => {
    invalidate = control.invalidate
    const delegate = new FileSystemSkillProvider(ctx, control, {
      providerName: config.providerName,
      includeDefaultRoots: config.includeDefaultRoots,
      dshHome: ctx.profileContext.home,
      bundledSkillDir: skillDir,
      watch: config.watch,
      customSkillDirs: config.customSkillDirs,
    })
    filesystem = delegate
    return {
      name: config.providerName,
      async list(options) {
        const observation = await (officeFilesystem??delegate).list(options)
        const candidates = Array.isArray(observation) ? observation : observation.candidates
        const refs = [...new Set(candidates.map(requiredCredential).filter(Boolean))]
        const configured = new Set()
        await Promise.all(refs.map(async (ref) => {
          try {
            if ((await ctx.credentials.describe(credentialRef(ref))).configured) configured.add(ref)
          } catch {
            // Enterprise-gated Skills fail closed when credential state is unavailable.
          }
        }))
        const capabilities = new Set()
        if (candidates.some(candidate => requiredCapability(candidate) === 'image-generation')) {
          const source = imageSource
          try {
            const providers = await source?.images?.list()
            // A provider read can finish after the optional service was removed
            // or replaced. Its old answer must not reopen a cached capability.
            if (source === imageSource && providers?.some(provider => provider.available === true)) capabilities.add('image-generation')
          } catch {
            // A missing or unready generic provider does not expose the skill.
          }
        }
        const availableBindings = new Set()
        const bindings = new Map(candidates.map(requiredAccountBinding).filter(Boolean).map(binding => [accountBindingKey(binding), binding]))
        await Promise.all([...bindings].map(async ([key, binding]) => {
          try {
            const account = ctx.get?.('oidcAccounts')
            if (await accountBindingAvailable(account, binding)) availableBindings.add(key)
          } catch { /* An unrelated login must not expose this institution's skill. */ }
        }))
        return gateObservation(filterObservation(observation, effectiveDisabled(settingsSource()), configured, capabilities, availableBindings), approvals, { trustedDirs })
      },
      async get(candidate, options) {
        // 真正加载技能正文时再核对一次指纹：允许后文件夹里的脚本被改过（目录可能还没刷新），就不加载并刷新目录。
        const { candidates } = await gateWorkspaceCandidates([candidate], approvals, { trustedDirs })
        if (candidates.length === 0) { invalidate(); return undefined }
        return (officeFilesystem??delegate).get(candidate, options)
      },
    }
  })

  // Shared is optional: public profiles without media services still discover
  // their ordinary skills. A dependency scope follows late mount/replacement
  // and invalidates both positive and negative catalog caches on every change.
  ctx.inject(['artifactServices'], (sharedCtx) => {
    const source = { images: sharedCtx.artifactServices.images, officeProvider: sharedCtx.artifactServices.officeProvider.bind(sharedCtx.artifactServices) }
    imageSource = source
    officeFilesystem = source.officeProvider(filesystem,{enabled:name=>!effectiveDisabled(settingsSource()).has(name)})
    invalidate()
    sharedCtx.on('artifact-services/images-changed', () => { invalidate() })
    sharedCtx.effect(() => () => {
      if (imageSource !== source) return
      imageSource = undefined
      officeFilesystem = undefined
      invalidate()
    })
  })

  // Credential updates are rare, and metadata may declare more institution
  // refs later. Invalidate the tiny catalog generically instead of coupling
  // this lifecycle seam back to ECNU's current key name.
  ctx.on('credentials/reference-updated', () => { invalidate() })
  ctx.on(WORKSPACE_SKILLS_DECIDED, () => { invalidate() })
  ctx.effect(() => registerWorkspaceCatalog(() => invalidate()), 'workspace skill approvals refresh')
  ctx.on('oidc/accounts-changed', () => { invalidate() })
  ctx.on('settings/document-updated', (namespace) => {
    if (namespace === SETTINGS_NAMESPACE) invalidate()
  })
  ctx.on('fs/observed', (target, _observation, actor) => {
    if (actor?.name !== 'write' && actor?.name !== 'edit') return
    filesystem.observeHostMutation(target.displayPath)
    // 官方只在技能主文件变动时刷新；工作区技能文件夹里任何文件被改，都要重新核对允许（审计 A4）。
    if (insideWorkspaceSkillRoot(target.displayPath)) invalidate()
  })
  // Native filesystem providers own watchers from 0.1.7 onward. A preset can
  // be disabled or reloaded while the Host stays alive; close those watchers.
  ctx.effect(() => () => filesystem.dispose(), 'product skill filesystem watcher')
}
