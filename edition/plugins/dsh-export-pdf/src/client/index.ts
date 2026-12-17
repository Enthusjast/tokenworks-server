/**
 * Browser half of the Session print export.
 *
 * One contribution: a client-owned command row in the composer's command menu.
 * The menu already renders an `添加` group and a `指令` group whose built-in
 * rows are ordered explicitly; a row the menu does not list closes the command
 * group in catalog order, which places this one directly under `下载日志`
 * without touching the menu's owner.
 *
 * The command carries a client action instead of a Host command: the row never
 * leaves a transcript entry, and `/printpdf` works the same way as picking it.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { ExportPdfController } from './controller.ts'
import { IconPrinterOutlineRegular } from './printer-icon.tsx'
import { ExportPdfStatus } from './StatusOverlay.tsx'
import { en, NS, zh, type ExportPdfKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Composer row copy and export status copy. */
    exportPdf: ExportPdfKey
  }
}

/** Stable Cordis plugin name (matches the package manifest). */
export const name = 'export-pdf'

/** Services this plugin reads: the command surface, copy, Sessions, and the shell overlay seat. */
export const inject = ['commandUi', 'locale', 'sessions', 'slots']

/** Command row name without the leading slash. */
const COMMAND_NAME = 'printpdf'

/**
 * Register the composer command and its status overlay.
 * @param ctx - browser context carrying the command, locale, and slot services.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'export-pdf: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new ExportPdfController(ctx)

  ctx.effect(() => ctx.commandUi.register({
    name: COMMAND_NAME,
    label: () => t('command.label'),
    description: () => t('command.description'),
    icon: IconPrinterOutlineRegular,
    // The row is offered only while the addressed Session has a retained
    // binding: without one there is no history to complete and no region to
    // clone, so the row would only be able to fail.
    available: session => ctx.sessions.binding(session.sessionId) !== undefined,
    ui: {
      kind: 'action',
      run: (session) => { void controller.run(session.sessionId) },
    },
  }), 'export-pdf: composer command')

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'export-pdf-status',
    locale: NS,
    inject: () => ({
      hooks: { status: controller.status },
      dismiss: () => { controller.dismiss() },
    }),
  }, ExportPdfStatus))
}
