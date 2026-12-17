/**
 * Run-status overlay: the only React this package renders.
 *
 * It reuses the shared transients instead of inventing a surface, so the busy
 * banner, the success notice, and a failure message look like every other
 * notice in the client.
 */

import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ExportStatus } from './controller.ts'
import { NS } from './locales.ts'

/** A banner that must outlast any plausible backfill. */
const PERSISTENT_HOLD_MS = 600000
/** A failure names what broke, so it needs time to be read. */
const FAILURE_HOLD_MS = 8000

/** Injected state and callbacks for the overlay. */
export interface ExportPdfStatusInjected {
  readonly hooks: {
    /** Live run status. */
    readonly status: ObservableSnapshot<ExportStatus>
  }
  /** Return the overlay to rest after a banner finishes. */
  readonly dismiss: () => void
}

/** Overlay props: the root shell seat plus this package's copy. */
export type ExportPdfStatusProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<typeof NS> & InjectFace<ExportPdfStatusInjected>

/**
 * Render the current export phase as a transient banner.
 * @param props - injected status, dismissal callback, and localized copy.
 * @returns the banner, or null while no run is visible.
 */
export function ExportPdfStatus({ useStatus, dismiss, t }: ExportPdfStatusProps): ReactNode {
  const status = useStatus(value => value)
  if (status.phase === 'idle') return null
  const success = status.phase === 'done'
  const working = status.phase === 'loading' || status.phase === 'building'
  return (
    <Toast
      key={status.seq}
      text={t(status.key)}
      {...success ? { tone: 'success' as const } : {}}
      holdMs={working ? PERSISTENT_HOLD_MS : FAILURE_HOLD_MS}
      onDone={dismiss}
    />
  )
}
