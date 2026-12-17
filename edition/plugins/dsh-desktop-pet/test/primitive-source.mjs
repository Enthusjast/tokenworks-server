// Official control sources for the settings tests: DSH 0.3 moved them under src/client/.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function primitiveSource(name) {
  const base = join(process.env.TOKENWORKS_UPSTREAM_ROOT, 'packages/client/ui-primitives/src')
  const current = join(base, 'client', `${name}.tsx`)
  return existsSync(current) ? current : join(base, `${name}.tsx`)
}
