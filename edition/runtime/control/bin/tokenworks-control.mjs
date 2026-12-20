#!/usr/bin/env node
// tokenworks-control 命令入口。
import { main } from '../cli.mjs'

process.exitCode = await main(process.argv.slice(2))
