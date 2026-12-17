export const projectURL = 'https://git.ustc.edu.cn/wangfeng/tokenworks'

export function feedbackURL(release) {
  // Allowlist public build facts. Never include inventory paths, profiles,
  // endpoints, credentials, logs or other machine/user data in the URL.
  const environment = [
    `${release.productName} ${release.productVersion}`,
    release.platform,
    `DSH Core ${release.dshVersion}`,
  ].filter(Boolean).join('\n')
  // A distribution may send feedback to its own tracker. A GitLab new-issue
  // form is prefilled the same way; any other page opens as configured.
  if (/^https:\/\//.test(release.feedbackUrl ?? '')) {
    const url = new URL(release.feedbackUrl)
    if (url.pathname.endsWith('/-/issues/new')) url.searchParams.set('issue[description]', `\n\n---\n${environment}`)
    return url.href
  }
  const url = new URL(`${projectURL}/-/issues/new`)
  url.searchParams.set('issue[description]', `\n\n---\n${environment}`)
  return url.href
}

export function visibleComponents(components) {
  return components.filter(item => item.id !== 'desktop-shell')
    .map(item => item.category === 'platform' ? { ...item, category: 'runtime' } : item)
}

// Plugin origins for the About page. A Loader entry's module specifier names
// its package; packages are grouped by who ships them. The release lists the
// product's own source packages and its locked external packages; an external
// package from another repository is a reviewed community plugin.
export const ORIGINS = ['dsh', 'builtin', 'community', 'user']

// 随包插件里没有自带显示名称的，在这里给名称，界面上不直接显示包名。
// 有自带名称（包内 locale/*.json 的 meta.title）的插件不用列在这里。
export const BUNDLED_TITLES = {
  '@chatecnu-work/dsh-skill-control-native': { zh: '技能开关控制', en: 'Skill control' },
  '@chatecnu-work/dsh-tool-artifact-publish': { zh: '生成文件登记', en: 'Generated file publishing' },
  '@eduwork/dsh-annotation': { zh: '历史批注显示', en: 'Earlier annotations (display only)' },
  '@eduwork/dsh-artifact-services': { zh: '创作共享服务', en: 'Creation shared services' },
  '@eduwork/dsh-desktop-pet': { zh: '桌面宠物与通知', en: 'Desktop pet and notifications' },
  '@eduwork/dsh-knowledge-studio': { zh: '创作工作室', en: 'Creation studio' },
  '@eduwork/dsh-literature': { zh: '文献检索', en: 'Literature research' },
  '@eduwork/dsh-mail': { zh: '邮件助手', en: 'Mail assistant' },
  '@eduwork/dsh-memory': { zh: '本地记忆', en: 'Local memory' },
  '@eduwork/dsh-oidc': { zh: '学校登录', en: 'School sign-in' },
  // 这个包自带 locale，但 0.12 开发包里实测宿主没有读到，仍显示包名，所以也登记在这里。
  '@eduwork/dsh-request-concurrency': { zh: '请求并发控制', en: 'Request concurrency' },
  '@eduwork/workbench-native': { zh: '旧会话导入与诊断', en: 'Legacy import and diagnostics' },
  '@ustc/tokenworks-desktop': { zh: '词元工坊桌面集成', en: 'TokenWorks desktop integration' },
}

export function packageOf(moduleName) {
  const parts = String(moduleName ?? '').split('/')
  return parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

export function pluginOrigins(entries, plugins = {}) {
  const builtin = new Set(plugins.builtin ?? [])
  const community = new Map((plugins.community ?? []).map(row => [row.name, row]))
  const groups = Object.fromEntries(ORIGINS.map(id => [id, new Map()]))
  for (const entry of entries ?? []) {
    const name = packageOf(entry.moduleName)
    if (!name || name.includes(':')) continue
    const origin = name.startsWith('@deepseek-ai/') ? 'dsh' : community.has(name) ? 'community'
      : builtin.has(name) ? 'builtin' : 'user'
    const row = groups[origin].get(name) ?? { name, entries: 0, enabled: false, title: null, bundledTitle: BUNDLED_TITLES[name] ?? null,
      ...(origin === 'builtin' ? { maker: 'edition' } : {}),
      ...(origin === 'community' ? { version: community.get(name).version ?? null, repository: community.get(name).repository ?? null } : {}) }
    row.entries += 1
    row.enabled ||= entry.enabled !== false
    // 插件没有自带名称时，宿主把包名或模块名当作名称返回，这种不算名称。
    const title = entry.meta?.title
    if (title && title !== name && title !== entry.moduleName) row.title ??= title
    groups[origin].set(name, row)
  }
  return ORIGINS.map(id => ({ id, packages: [...groups[id].values()].sort((a, b) => a.name.localeCompare(b.name)) }))
}
