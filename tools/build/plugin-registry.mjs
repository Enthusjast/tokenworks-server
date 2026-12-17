// 随包插件清单（审计 1215 R3）：edition/distribution.json 的 plugins，按打包顺序列出每个随包插件。
// 打包（build-campus.mjs）、检查清单（checks.mjs）都从这里读；tools/test/plugin-registry.test.mjs 核对它与来源登记、
// PLUGIN-UPSTREAMS.md、开发用配置（configure-desktop-dev.mjs）和检查清单一致。新增随包插件只在清单里加一行。
//
// 每行的字段：
//   id、name          插件 id 与包名，原样写进打包出的 cordis 配置
//   source            源目录（相对仓库根目录）
//   config            插件配置，原样写进打包出的 cordis 配置；要从本文件其他部分算出的用 derivedConfig（见 DERIVED_CONFIG）
//   disabled          打包后默认停用
//   vendorPackages    打包时另装的 npm 包（见 tools/upstream/edition-vendor-packages.mjs）
//   isolatedBuild     在独立构建目录里 npm ci、npm run check（tools/build/run-isolated-builds.mjs）
//   root              来源归属，只供来源审计（audit-eduwork-distribution.mjs）
//   tests.group       插件自己的单测在哪里跑，取值见 TEST_GROUPS
//   tests.env         campus 组跑它时设的环境变量，值是相对仓库根目录的路径
//   tests.release     false：签名正式版的 campus 检查不跑
//   tests.unrun       已知不在任何检查里跑的测试文件（要写明，免得一致性测试报错；能跑起来后删掉）
//   upstream          上游类别，取值见 UPSTREAM_KINDS，与 docs/upstream/PLUGIN-UPSTREAMS.md 的四类对应
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const TEST_GROUPS = {
  repo: '不需要构建：checks.mjs 的 repo 组跑（有 test 脚本用 npm test），campus 组再递归跑一遍',
  campus: '要从校园构建或官方检出解析 @deepseek-ai/* 等包：只在 checks.mjs 的 campus 组跑',
  'campus-step': 'checks.mjs 的 campus 组里有它单独的一项（自己的环境变量、文件范围或配套探针）',
  'package-build': '在 build-campus.mjs 的独立构建目录里随 npm run check 跑',
  none: '没有自己的单测（行为由 tools/ 下的测试和探针覆盖）',
}

export const UPSTREAM_KINDS = {
  npm: '一、整包跟上游',
  'cherry-pick': '二、挑着搬',
  fork: '三、本仓维护的分叉',
  'first-party': '四、本校自研',
}

/** 要从 distribution.json 其他部分算出的插件配置。 */
export const DERIVED_CONFIG = {
  // 内置技能里默认不启用的那些。
  defaultDisabledSkills: distribution => ({ defaultDisabled: distribution.skills.filter(skill => !skill.defaultEnabled).map(skill => skill.name) }),
  // 邮件助手与官方补丁行共用一份配置。
  mailAssistantPatch: distribution => distribution.patches.find(row => row.id === 'dsh-mail-assistant').config,
  // 知识工作室的共享服务：技能由知识工作室自己带；出图跟随产品能力开关。
  studioServices: distribution => ({ skills: false, images: { enabled: distribution.capabilities.runtimeImages } }),
}

export function readDistribution(root) {
  return JSON.parse(readFileSync(join(root, 'edition/distribution.json'), 'utf8'))
}

/** 插件所在的 edition/plugins/ 下的目录名（知识工作室的共享服务在它的子目录里，算知识工作室）。 */
export function pluginDirectory(row) {
  const parts = row.source.split('/')
  if (parts[0] !== 'edition' || parts[1] !== 'plugins' || !parts[2]) throw Error(`${row.id}: source must be under edition/plugins/`)
  return parts[2]
}

/** 按打包顺序返回插件行；derivedConfig 换成算好的 config，字段位置不变。 */
export function bundledPlugins(distribution) {
  return distribution.plugins.map(row => {
    if (row.derivedConfig === undefined) return row
    const derive = DERIVED_CONFIG[row.derivedConfig]
    if (!derive) throw Error(`${row.id}: unknown derivedConfig ${row.derivedConfig}`)
    if (row.config !== undefined) throw Error(`${row.id}: set config or derivedConfig, not both`)
    return Object.fromEntries(Object.entries(row).map(([key, value]) => key === 'derivedConfig' ? ['config', derive(distribution)] : [key, value]))
  })
}

/** 打包出的 cordis 配置里的插件行：只有 id、name、config、disabled。 */
export function cordisEntry({ id, name, config, disabled }) {
  return { id, name, ...(config !== undefined ? { config } : {}), ...(disabled !== undefined ? { disabled } : {}) }
}
