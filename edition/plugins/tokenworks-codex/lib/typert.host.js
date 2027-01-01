// dsh-typert-loader 在插件挂载时读取，形状同 edition/shared/typert-manifest.mjs。
import { PACKAGE, descriptors } from './typert-schemas.js'

export const TYPERT = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  invocations: descriptors,
  model: { services: [], events: [], objects: [] },
}
export default TYPERT
