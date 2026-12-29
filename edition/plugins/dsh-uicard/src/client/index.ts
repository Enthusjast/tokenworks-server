/** Independent client plugin using only DSH's official language-keyed fence HOC. */
import { UicardFenceLayer } from './Uicard.tsx'

export { UicardFenceLayer } from './Uicard.tsx'
export const name = 'uicard'
export const inject = ['slots']

interface SlotContext {
  slots: {
    inject(name: string, contribute: () => unknown): unknown
    register(entry: { name: string; key: string; id: string }, component: unknown): unknown
  }
}

/** Register in-place rendering; no DOM scan and no core Markdown modification. */
export function apply(ctx: SlotContext): void {
  ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
    name: 'conversation.chat.markdown.fence',
    key: 'uicard',
    id: '@ustc/dsh-uicard/fence/uicard',
  }, UicardFenceLayer))
}
