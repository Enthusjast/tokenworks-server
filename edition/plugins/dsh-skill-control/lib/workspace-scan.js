// 给界面用：列出某个工作目录下的工作区技能，以及它们是否已被允许、会不会顶替同名的个人或内置技能（审计 A4）。
// 用官方的文件系统提供方扫描，规则与模型看到的目录一致；不开文件监听，扫完即释放。
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { WorkspaceSkillApprovals, approvalStorePath, gateWorkspaceCandidates, isWorkspaceCandidate } from './workspace-approval.js'

const DESCRIPTION_LIMIT = 300

export function trustedSkillDirs(home) {
  return [join(home, 'skills'), join(process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'), 'skills')]
}

/**
 * @param {object} ctx Host 上下文（skill-filesystem 用它的 fs 与 logger）。
 * @param {{cwd: string, home: string, bundledSkillDir?: string}} options
 * @returns {Promise<{projectRoot: string|null, skills: object[]}>} skills 里 allowed 为 false 的就是待确认的。
 */
export async function scanWorkspaceSkills(ctx, { cwd, home, bundledSkillDir }) {
  const lifetime = new AbortController()
  const provider = new FileSystemSkillProvider(ctx, { invalidate() {}, signal: lifetime.signal }, {
    providerName: 'tokenworks-workspace-scan', includeDefaultRoots: true, dshHome: home, watch: false,
    ...(bundledSkillDir ? { bundledSkillDir } : {}),
  })
  try {
    const observation = await provider.list({ cwd })
    const candidates = Array.isArray(observation) ? observation : observation.candidates
    const trustedDirs = trustedSkillDirs(home)
    const approvals = new WorkspaceSkillApprovals(approvalStorePath(home))
    const { pending } = await gateWorkspaceCandidates(candidates, approvals, { trustedDirs })
    const others = new Set(candidates.filter(candidate => !isWorkspaceCandidate(candidate)).map(candidate => candidate.name))
    const skills = []
    let projectRoot = null
    for (const candidate of candidates) {
      if (!isWorkspaceCandidate(candidate)) continue
      const item = pending.find(row => row.candidate === candidate)
      const path = candidate.locator?.path ?? ''
      if (item === undefined) {
        // 已允许，或在用户自己的技能目录里（主目录当工作目录时）。
        skills.push({ name: candidate.name, description: short(candidate.description), path, file: path, allowed: true, sha256: '', shadows: others.has(candidate.name) })
        continue
      }
      projectRoot ??= item.projectRoot ?? null
      skills.push({ name: candidate.name, description: short(candidate.description),
        path: item.projectRoot ? relative(item.projectRoot, path) : path, file: path,
        allowed: false, sha256: item.sha256 ?? '', tooLarge: item.tooLarge === true, shadows: others.has(candidate.name), projectRoot: item.projectRoot ?? null })
    }
    return { projectRoot, skills }
  } finally {
    lifetime.abort()
    await provider.dispose()
  }
}

function short(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > DESCRIPTION_LIMIT ? flat.slice(0, DESCRIPTION_LIMIT) + '…' : flat
}
