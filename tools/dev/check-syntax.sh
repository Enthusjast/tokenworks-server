#!/usr/bin/env bash
# 脚本语法（与 CI 的「脚本语法」一步相同）：shell 脚本 -n，tools 与 edition/runtime/cli 下的 .mjs 逐个 node --check。
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
bash -n tools/Build-Runtime.sh
sh -n edition/runtime/cli/install.sh
git ls-files -- tools edition/runtime/cli | grep '\.mjs$' | while read -r file; do
  [ -f "$file" ] || continue
  node --check "$file" || exit 1
done
