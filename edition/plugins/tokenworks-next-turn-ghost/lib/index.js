// 宿主端：只往系统提示词里加一段「下一句建议」约定。
// 不注册任何 HTTP 路由、不调用模型、不读会话存储、不起子进程、不读环境变量、不写文件、无遥测、无外链。
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_MAX_LENGTH, MAX_MAX_LENGTH, MIN_MAX_LENGTH, RETIREMENT, SECTION_NAME, SECTION_ORDER,
  buildInstruction, isEligibleSession, normalizeConfig,
} from './prompt.js'

export * from './prompt.js'

export const name = 'tokenworks-next-turn-ghost'
export const inject = ['systemPrompt']

export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  maxLength: z.natural().min(MIN_MAX_LENGTH).max(MAX_MAX_LENGTH).default(DEFAULT_MAX_LENGTH).volatile(),
})

export function apply(ctx, config) {
  ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    interpolate: false,
    text: (context) => {
      // 每次装配都读 volatile 字段的当前值，不在启动时快照。
      const current = normalizeConfig(config)
      if (!current.enabled || !isEligibleSession(context)) return ''
      return buildInstruction(current.maxLength)
    },
    retirement: RETIREMENT,
  })
  // 本插件自带「设置」页，不让设置服务再自动生成一份表单。
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
