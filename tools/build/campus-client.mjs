// 正式打包与开发监听共用入口、外部依赖和模块加载器。
import { join } from 'node:path'
import { readFileSync } from 'node:fs'

export const clientEntries = new Map(Object.entries({
  'tokenworks-desktop': 'src/client.js',
  'enterprise-oidc': 'src/client/index.ts',
  'dsh-mail-assistant': 'src/client/index.tsx',
  'eduwork-concurrency': 'src/client.js',
  'skill-manager': 'src/client.js',
  'eduwork-workbench-native': 'src/client.js',
  'activity-insights': 'src/client/index.ts',
  'component-inventory-ui': 'src/client/index.ts',
  'tokenworks-hero-scenes': 'src/client.js',
}))

// 官方 web/src/seed.ts 在插件启动前注册 zod，只能按裸包名从 ModuleLoader 取。
export function externalClientModule(name) {
  return name === 'zod' || name === 'react' || name === 'react-dom' || name.startsWith('react/') ||
    name.startsWith('react-dom/') || name === '@deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-store'
}

export async function buildCampusClient(root, entry, outDir, development = false) {
  const file = clientEntries.get(entry.id)
  if (!file || (entry.isolatedBuild && !development)) return
  const { build } = await import('tsdown')
  await build({
    config: false, entry: { client: join(root, entry.source, file) }, outDir,
    format: 'cjs', platform: 'browser', target: 'es2022', dts: false, sourcemap: development ? 'inline' : false, clean: false,
    plugins: [{
      name: 'campus-inline-style',
      load(id) {
        if (id.endsWith('.css?raw')) return { code: readFileSync(id.slice(0, -4), 'utf8'), moduleType: 'text' }
      },
    }],
    alias: { '@chatecnu-work/dsh-component-inventory-native/remote': join(root, 'edition/plugins/dsh-component-inventory/lib/typert.remote-client.js') },
    deps: { neverBundle: externalClientModule, alwaysBundle: name => !externalClientModule(name) },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({id:${JSON.stringify(entry.name)},factory:(require)=>{`,
      footer: 'return module.exports;}});', intro: 'var module={exports:{}};var exports=module.exports;',
    },
  })
}
