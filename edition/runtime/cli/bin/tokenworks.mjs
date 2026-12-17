#!/usr/bin/env node
// tokenworks 命令入口（docs/planning/TOKENWORKS-RUNTIME.md §6）。
import { run } from '../lib/cli.mjs'

process.exitCode = await run(process.argv.slice(2))
