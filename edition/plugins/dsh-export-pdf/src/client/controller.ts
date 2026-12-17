/**
 * Export run lifecycle.
 *
 * One export at a time per page. The run has three visible phases: loading
 * earlier history (so the print document is the whole Session, not the part
 * the reader happened to scroll to), building the print document, and the
 * browser's own print dialog. Everything the phases need is read from the
 * Session Controller and the rendered conversation; a run never writes to the
 * Session, the settings, or the DOM.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ClientSessionContext } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { printRegion } from './frame.ts'
import type { ExportPdfKey } from './locales.ts'

/**
 * Older-history pages one export may pull. A bound, not a preference: it keeps
 * a runaway backfill from pinning the tab, and a Session beyond it reports
 * `error.tooLong` instead of printing a truncated record.
 */
const MAX_HISTORY_PAGES = 200

/** Consecutive pages that add no event before the backfill is declared stuck. */
const MAX_STALLED_PAGES = 3

/** Visible phase of one export run. */
export type ExportPhase = 'idle' | 'loading' | 'building' | 'done' | 'error'

/** Snapshot published to the status overlay. */
export interface ExportStatus {
  readonly phase: ExportPhase
  /** Copy key; resolved with the live translator when rendered. */
  readonly key: ExportPdfKey
  /** Publication sequence, so a repeated message restarts its banner cycle. */
  readonly seq: number
}

/** A refusal that owns a localized cause. */
class ExportFailure extends Error {
  /**
   * @param key - copy key describing the cause.
   */
  constructor(readonly key: ExportPdfKey) {
    super(key)
  }
}

/** One retained Session binding. */
type Binding = NonNullable<ReturnType<ClientContext['sessions']['binding']>>

/** Drives one export run and publishes its phase. */
export class ExportPdfController {
  /** Live run status consumed by the overlay. */
  readonly status: SnapshotStore<ExportStatus> = createSnapshotStore<ExportStatus>({
    phase: 'idle',
    key: 'busy.building',
    seq: 0,
  })

  private busy = false
  private seq = 0

  /**
   * @param ctx - client context carrying the Session Controller.
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Export the whole Session behind `sessionId`.
   *
   * Silently ignores a second invocation while one is running: the command row
   * stays clickable, so a double click must not queue two print dialogs.
   * @param sessionId - Session addressed by the invoking command.
   */
  async run(sessionId: ClientSessionContext['sessionId']): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const binding = this.ctx.sessions.binding(sessionId)
      if (binding === undefined) throw new ExportFailure('error.noSession')
      if (binding.session.getSnapshot().running) throw new ExportFailure('error.running')
      await this.backfill(sessionId, binding)
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure('error.noSession')
      // The region wrapper outlives the active view: the trajectory view renders
      // inside the same region, so its presence proves nothing. Only the chat
      // flow marks a view this plugin can clone.
      const root = document.querySelector<HTMLElement>('[data-conversation-region="chat"]')
      if (root === null || root.querySelector('[data-chat-flow]') === null) throw new ExportFailure('error.noView')
      this.publish('building', 'busy.building')
      await frames(2)
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure('error.noSession')
      const liveRoot = document.querySelector<HTMLElement>('[data-conversation-region="chat"]')
      if (liveRoot === null || liveRoot.querySelector('[data-chat-flow]') === null) throw new ExportFailure('error.noView')
      const outcome = await printRegion(liveRoot)
      if (outcome === 'cancelled') this.dismiss()
      else this.publish('done', outcome === 'saved' ? 'done.saved' : 'done.printed')
    } catch (error) {
      this.fail(error)
    } finally {
      this.busy = false
    }
  }

  private isSessionStillActive(sessionId: ClientSessionContext['sessionId'], binding: Binding): boolean {
    if (this.ctx.sessions.binding(sessionId) !== binding) return false
    const list = (this.ctx.sessions as {
      list?: {
        getSnapshot?(): {
          current?: unknown
          byId?: Record<string, { retainedBy?: { mainView?: number } }>
        }
      }
    }).list
    if (typeof list?.getSnapshot === 'function') {
      const snap = list.getSnapshot()
      if (snap?.current !== undefined && snap.current !== sessionId) return false
      const mainView = snap?.byId?.[sessionId]?.retainedBy?.mainView
      if (typeof mainView === 'number' && mainView <= 0) return false
    }
    return true
  }

  /**
   * Drop the current banner, returning the overlay to rest.
   *
   * Allowed while a run is in flight: the banner reports progress, it is not a
   * lock. A run that is still working republishes its phase at the next step.
   */
  dismiss(): void {
    this.status.set({ phase: 'idle', key: 'busy.building', seq: this.seq })
  }

  /**
   * Load every older page, so the print document starts at the first message.
   * @param sessionId - Session being exported.
   * @param binding - the Session binding being exported.
   */
  private async backfill(sessionId: ClientSessionContext['sessionId'], binding: Binding): Promise<void> {
    if (!binding.session.getSnapshot().hasMore) return
    this.publish('loading', 'busy.loading')
    let stalled = 0
    for (let page = 0; binding.session.getSnapshot().hasMore; page += 1) {
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure('error.noSession')
      if (page >= MAX_HISTORY_PAGES) throw new ExportFailure('error.tooLong')
      const before = binding.eventSource.getSnapshot().entries.length
      await binding.session.loadOlder()
      await frames(2)
      if (!this.isSessionStillActive(sessionId, binding)) throw new ExportFailure('error.noSession')
      const after = binding.eventSource.getSnapshot().entries.length
      stalled = after > before ? 0 : stalled + 1
      if (stalled >= MAX_STALLED_PAGES) throw new ExportFailure('error.stalled')
    }
  }

  /**
   * Publish one phase with its copy key.
   * @param phase - phase to publish.
   * @param key - copy key describing the phase.
   */
  private publish(phase: ExportPhase, key: ExportPdfKey): void {
    this.seq += 1
    this.status.set({ phase, key, seq: this.seq })
  }

  /**
   * Report a failed run.
   * @param error - the failure that ended the run.
   */
  private fail(error: unknown): void {
    if (error instanceof ExportFailure) {
      this.publish('error', error.key)
      return
    }
    console.error('[export-pdf] export failed:', error)
    this.publish('error', 'error.print')
  }
}

/**
 * Wait for the next paint boundary, so cloned content includes the frame that
 * just committed.
 * @param count - frames to wait.
 * @returns completion of the frames.
 */
function frames(count: number): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const step = (): void => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
        return
      }
      window.requestAnimationFrame(step)
    }
    window.requestAnimationFrame(step)
  })
}
