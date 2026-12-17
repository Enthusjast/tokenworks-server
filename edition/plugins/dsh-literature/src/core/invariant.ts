/**
 * Package-owned invariant companion for `@eduwork/dsh-literature/core`.
 * @module @eduwork/dsh-literature/core/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
/** DSH 0.3 removed `@deepseek-ai/dsh-invariants`; the installer shape is kept locally for 0.2.x hosts. */
type InvariantInstaller = () => void
/** The 0.2.x invariant service this companion registers with; DSH 0.3 no longer provides it. */
type InvariantContext = Context & { invariants: { register(name: string, install: InvariantInstaller): () => void } }

const PACKAGE_NAME = '@eduwork/dsh-literature/core'

/** Cordis companion plugin name. */
export const name = 'literature-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: the source registry is private and every merge/fallback rule is enforced
 * on each call; the seam publishes no independent event or mutable-data relation.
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
