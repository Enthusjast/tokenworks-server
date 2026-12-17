// 保存所选皮肤，并在每次返回页面时先注入皮肤样式与标记，避免首屏闪回默认配色。
// skin 为 volatile 字段：DSH 设置服务按插件条目 id（tokenworks-skins）写入 cordis.patch.yml。
import z from '@deepseek-ai/schemastery'
import { DEFAULT_SKIN, normalizeSkin, skinBootScript, skinStylesheet } from './skins.js'

export const name = 'tokenworks-skins'

// 用字符串而不是枚举：以后删除或改名某个皮肤时，旧的保存值不会让配置校验失败，读取时回落到默认。
export const Config = z.object({
  skin: z.string().default(DEFAULT_SKIN).volatile(),
})

export function apply(ctx, config) {
  // 皮肤在「设置 → 通用」中选择，不在插件配置页显示表单。
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  ctx.on('webserver/index-inject', (table) => {
    table.push(
      { kind: 'style', text: skinStylesheet() },
      { kind: 'script', placement: 'body', text: skinBootScript(normalizeSkin(config.skin.get())) },
    )
  }, { prepend: true })
}
