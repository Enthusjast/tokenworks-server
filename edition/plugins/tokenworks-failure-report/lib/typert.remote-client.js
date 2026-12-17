// Client 面挂载进 ctx.remote 的描述（$mount 的参数，形状在 edition/shared/typert-manifest.mjs）。
import { remoteTypert } from './typert-manifest.mjs'
import { descriptors } from './typert-schemas.js'
export const TYPERT_REMOTE = remoteTypert('@ustc/tokenworks-failure-report', descriptors)
export default TYPERT_REMOTE
