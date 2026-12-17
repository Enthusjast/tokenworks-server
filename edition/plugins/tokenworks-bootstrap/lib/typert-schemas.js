// tokenworksAccount 的 typert 描述（宿主端）。格式定义在 account-schemas.js，这里只传入 zod。
import { z } from 'zod'
import { accountDescriptors } from './account-schemas.js'
export const descriptors = accountDescriptors(z)
