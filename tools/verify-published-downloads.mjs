#!/usr/bin/env node
// 转发：本脚本 2026-12 搬到 tools/release/verify-published-downloads.mjs（tools 按用途分目录，审计 1215 第 4-3 节）。
// 只为仓库外按旧路径调用的定时任务保留：负责人 Mac 和 nginx 主机每周一次的核对（docs/ops/UPDATES-SERVER.md）。
// 删除条件：这两处定时任务都改成新路径，且各跑通一次之后。
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const result = spawnSync(process.execPath, [fileURLToPath(new URL('./release/verify-published-downloads.mjs', import.meta.url)), ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(result.status ?? 1)
