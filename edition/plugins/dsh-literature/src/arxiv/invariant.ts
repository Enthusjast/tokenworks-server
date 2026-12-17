/**
 * Package-owned invariant companion for `@eduwork/dsh-literature/arxiv`.
 * @module @eduwork/dsh-literature/arxiv/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
/** DSH 0.3 removed `@deepseek-ai/dsh-invariants`; the installer shape is kept locally for 0.2.x hosts. */
type InvariantInstaller = () => void
/** The 0.2.x invariant service this companion registers with; DSH 0.3 no longer provides it. */
type InvariantContext = Context & { invariants: { register(name: string, install: InvariantInstaller): () => void } }

const PACKAGE_NAME = '@eduwork/dsh-literature/arxiv'

/** Cordis companion plugin name. */
export const name = 'literature-arxiv-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this source exposes no independent event sequence or mutable data relation
 * beyond contracts enforced at its owning seam.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve((ctx as InvariantContext).invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
