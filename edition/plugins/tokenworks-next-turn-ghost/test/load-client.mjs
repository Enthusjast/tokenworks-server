// 在 Node 里加载浏览器端的 lib/client.js：桩掉 window.__ModuleLoader__ 与 require('react')。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

const react = {
  createElement: () => null,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: factory => factory(),
  useRef: () => ({ current: null }),
  useState: () => [undefined, () => {}],
  useSyncExternalStore: () => undefined,
}

export function loadClient() {
  const source = readFileSync(join(here, '../lib/client.js'), 'utf8')
  let exported = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load({ factory }) {
          exported = factory(name => {
            if (name === 'react') return react
            throw new Error('unexpected require: ' + name)
          })
        },
      },
    },
  }
  vm.runInNewContext(source, sandbox)
  if (!exported || !exported.__nextTurnTest) throw new Error('lib/client.js 没有导出 __nextTurnTest')
  return exported
}
