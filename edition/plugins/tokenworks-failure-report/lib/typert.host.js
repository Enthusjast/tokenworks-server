// Host 面的 Typert 清单：dsh-typert-loader 在插件挂载时读它，把调用注册进 ctx.typert（形状在 edition/shared/typert-manifest.mjs）。
import { hostTypert } from './typert-manifest.mjs'
import { descriptors } from './typert-schemas.js'
export const TYPERT = hostTypert('@ustc/tokenworks-failure-report', descriptors)
export default TYPERT
