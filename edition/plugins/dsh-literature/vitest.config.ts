import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
export const aliases = Object.fromEntries(Object.entries({
  "@eduwork/dsh-literature/core/invariant": "./src/core/invariant.ts",
  "@eduwork/dsh-literature/dblp/invariant": "./src/dblp/invariant.ts",
  "@eduwork/dsh-literature/arxiv/invariant": "./src/arxiv/invariant.ts",
  "@eduwork/dsh-literature/tool/invariant": "./src/tool/invariant.ts",
  "@eduwork/dsh-literature/core": "./src/core/index.ts",
  "@eduwork/dsh-literature/dblp": "./src/dblp/index.ts",
  "@eduwork/dsh-literature/arxiv": "./src/arxiv/index.ts",
  "@eduwork/dsh-literature/tool": "./src/tool/index.ts"
}).map(([name, path]) => [name, fileURLToPath(new URL(path, import.meta.url))]))
// 签名机上与其他校园包并行构建时，PDF 运行时首次加载超过默认 5 秒（作业 33949、33963），
// 205 演练时两次都要 49 秒（作业 35506、35538），放宽到 120 秒。加载完之后的 PDF 用例都在几毫秒内。
export default defineConfig({resolve:{alias:aliases},test:{testTimeout:120_000,setupFiles:['./tests/setup-dns.ts'],include:['tests/**/*.spec.ts'],exclude:['tests/core/zz-search-perf.spec.ts']}})
