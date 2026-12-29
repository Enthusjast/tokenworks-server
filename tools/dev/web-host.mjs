// 由 web.mjs 在选定的官方工作区下通过 tsx/esm 启动。沿用官方 profile-boot 的就绪、登录链接和退出流程。
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PROFILE_BUNDLES, PROFILE_NAME } from '../../edition/runtime/cli/lib/paths.mjs'
import { repoRoot } from './base.mjs'

const [installAnchor, ...args] = process.argv.slice(2)
// 官方源码路径由 --upstream 和准备记录决定，不能静态绑定到某一份检出。
const source = path => import(pathToFileURL(join(process.cwd(), path)).href)
const boot = await source('packages/boot/app-boot/src/index.ts')
const { runProfile } = await source('apps/cli/src/profile-boot.ts')
const profileDir = boot.resolveProfileDir(PROFILE_NAME)
boot.initProfile(profileDir, PROFILE_BUNDLES)
const profile = boot.loadProfileDirectory('dsh', profileDir, installAnchor)
for (const name of PROFILE_BUNDLES) {
  if (!profile.layers.some(layer => layer.packageName === name)) {
    throw Error(profile.skippedBundles.find(item => item.packageName === name)?.reason ?? `开发配置缺少 ${name}`)
  }
}
await runProfile({
  environment: boot.loadLayeredEnv('dsh'), profile: PROFILE_NAME, resolvedProfile: { profile, installAnchor },
  patchFiles: [join(repoRoot, 'edition/desktop/distribution-policy.json'), join(repoRoot, 'edition/runtime/runtime.patch.yml')],
  args: ['--no-open', ...args],
})
