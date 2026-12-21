#!/usr/bin/env bash
# 来源回执、审计与登记（与 CI 同一个口径）：审计的是导出的源码快照（只含入库与已登记的新文件），
# 不是带本机残留文件的工作区。快照用完即删。
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
snapshot=$(node tools/build/export-desktop-source.mjs .)
trap 'rm -rf -- "$snapshot"' EXIT
node tools/upstream/refresh-core-receipt.mjs "$snapshot" --edition tokenworks --snapshot
node tools/upstream/audit-eduwork-distribution.mjs --root "$snapshot" --edition tokenworks --verify-receipt
node tools/upstream/check-sources.mjs "$snapshot"
