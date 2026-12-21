#!/usr/bin/env bash
# 在锁定的 Node 与 pnpm（desktop.lock.json）下执行一条命令：pnpm build 用。
#
#   bash tools/dev/toolchain.sh <命令> [参数…]
#
# Build-Runtime.sh 要求 PATH 上就是锁定版本的 node 与 pnpm；这里用 tools/build/pinned-node.sh 与
# pinned-toolchain.mjs 把它们准备好（归档按锁文件的 SHA-256 核对，pnpm 按 integrity 核对），再执行命令。
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
# shellcheck source=tools/build/pinned-node.sh
source "$root/tools/build/pinned-node.sh"
use_pinned_node "$root/.local/toolchain" "$root/.local/downloads/node"
pnpm_bin=$(node tools/build/pinned-toolchain.mjs pnpm --prefix "$root/.local/pnpm")
PATH="$pnpm_bin:$PATH"
export PATH
exec "$@"
