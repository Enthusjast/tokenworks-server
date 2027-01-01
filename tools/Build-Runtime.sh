#!/usr/bin/env bash
# 构建无头 Runtime 的未签名发行包（Linux x64）。docs/planning/TOKENWORKS-RUNTIME.md §12。
#
#   bash tools/Build-Runtime.sh <锁定的官方检出> <版本>
#
# 版本：正式渠道不带预发布后缀（0.3.4）；测试包是 0.3.4-test.<日期>.<序号>（§12.3）。
# 12.2 的 A 路线：dsh 树由官方的 prepare:dsh 产出，再由补丁里的 tokenworks-runtime.ts 并入校园包；
# primary runtime、媒体浏览器和 Node 按锁文件取，布局、清单与打包由 tools/build/build-runtime.mjs 负责。
set -euo pipefail
edition_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
upstream_root=$(cd -- "${1:?Pass the pinned official checkout}" && pwd -P)
build_version=${2:?Pass an explicit build version}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo 'Linux x64 host required' >&2; exit 1 ;;
esac
cd "$edition_root"
checkout=$edition_root
[[ $(node --version) == "v$(node -p "require('./desktop.lock.json').node")" ]] || { echo 'Pinned Node version required' >&2; exit 1; }
[[ $(pnpm --version) == "$(node -p "require('./desktop.lock.json').pnpm")" ]] || { echo 'Pinned pnpm version required' >&2; exit 1; }
[[ $(git -C "$upstream_root" rev-parse HEAD) == "$(node -p "require('./desktop.lock.json').commit")" ]] || { echo 'Official source commit mismatch' >&2; exit 1; }
# 可复现构建（§12.1）：包里的时间戳一律取锁定提交的提交时间，不取构建机上的当前时间；
# TokenWorks 自己的提交由检出带进来（源码快照不是 git 检出，build-runtime.mjs 在快照里算不出来）。
lock_commit=$(node -p "require('./desktop.lock.json').commit")
SOURCE_DATE_EPOCH=$(git -C "$upstream_root" show -s --format=%ct "$lock_commit")
export SOURCE_DATE_EPOCH
TOKENWORKS_COMMIT=$(git -C "$checkout" rev-parse HEAD 2>/dev/null || true)
export TOKENWORKS_COMMIT
if [[ -e "$edition_root/.git" ]]; then
  if [[ -d "$edition_root/.local" ]]; then
    find "$edition_root/.local" -mindepth 1 -maxdepth 1 -type d -name 'src-*' -exec rm -rf -- {} + || echo 'Stale source snapshots under .local/ could not be removed' >&2
  fi
  edition_root=$(node tools/build/export-desktop-source.mjs "$edition_root")
  cd "$edition_root"
fi
node tools/upstream/audit-eduwork-distribution.mjs --root "$edition_root" --edition tokenworks --verify-receipt
node --test tools/test/source-receipt.test.mjs
node tools/upstream/check-sources.mjs "$edition_root"
node tools/build/desktop-patch.mjs verify --root "$edition_root" --upstream "$upstream_root"
if ! git -C "$upstream_root" apply --reverse --check "$edition_root/edition/desktop/deepseek.patch" 2>/dev/null; then
  git -C "$upstream_root" apply --check "$edition_root/edition/desktop/deepseek.patch"
  git -C "$upstream_root" apply "$edition_root/edition/desktop/deepseek.patch"
fi
pnpm --dir "$upstream_root" install --frozen-lockfile
node tools/build/prepare-desktop-dev.mjs "$upstream_root"

# 上游构建（§12.1 第 4 步）：原生模块、Host 库、客户端库、Web 前端。
pnpm --dir "$upstream_root" run build:native-system
pnpm --dir "$upstream_root" run build:lib:host
pnpm --dir "$upstream_root" run build:lib:client
pnpm --dir "$upstream_root" run build:web

mkdir -p .local
build_root=$(mktemp -d "$edition_root/.local/runtime-build-XXXXXX")
export TOKENWORKS_EDITION_ROOT="$edition_root" TOKENWORKS_CAMPUS_DIR="$build_root/campus" TOKENWORKS_DESKTOP=1
export DSH_GATE_CONCURRENCY=2 DSH_GATE_FAIL_FAST=1
read -r dsh_dir runtime_dir < <(cd "$upstream_root/apps/desktop" && node --input-type=module -e "
import { desktopTargetBuildPaths, resolveDesktopBuildTarget } from './scripts/desktop-build-paths.mjs'
const paths = desktopTargetBuildPaths(resolveDesktopBuildTarget())
console.log(paths.dsh, paths.runtime)")

# dsh 树与校园包（§12.2 A 路线）：官方打包脚本的准备阶段，按它自己的顺序做
# 打包本地包 → prepare:runtime → prepare:packages → prepare:dsh → build-campus.mjs（校园包，Office 的 Python 取自
# 刚准备好的 primary runtime）→ 补丁里的 tokenworks-runtime.ts 并入校园包并封存清单。--prepare-only 不出 Electron 包。
# 顺序不能自己拼：prepare:packages 要读打包好的 packed/dsh、packed/vendor、packed/landlock。
# linux-x64 的准备阶段只有一条路：官方脚本不允许 --unsigned 与 --prepare-only 同用，而 linux-x64 又要求
# --unsigned 或 TOKENWORKS_RELEASE=1。这里用后者（学校发行环境；只影响准备阶段，不签名、不出 Electron 包）。
export TOKENWORKS_RELEASE=1 TOKENWORKS_IDENTITY="${TOKENWORKS_IDENTITY:-release}"
# Linux Runtime 的 Chrome 只打进独立 browser 组件，不在 media 内重复携带。
export TOKENWORKS_BUNDLE_BROWSER=0
export TOKENWORKS_UPDATE_BASE_URL="${TOKENWORKS_UPDATE_BASE_URL:-$(node -p "require('$edition_root/edition/publisher/desktop-updates.json').baseURL")}"
pnpm --dir "$upstream_root/apps/desktop" exec tsx scripts/package-target.ts linux-x64 --prepare-only --build-version "$build_version"

# Runtime 包里的 Node：按 desktop.lock.json 的 node 与 nodeLinuxSHA256 取官方归档（§12.1 第 9 步）。
# shellcheck source=tools/build/pinned-node.sh
source "$edition_root/tools/build/pinned-node.sh"
node_extract="$build_root/node"
use_pinned_node "$node_extract" "${TOKENWORKS_NODE_CACHE:-$edition_root/.local/downloads/node}"
node_dir="$node_extract/node-v$(node -p "require('$edition_root/desktop.lock.json').node")-linux-x64"

# 媒体浏览器：按 edition/desktop/media-browser.lock.json 的 linuxX64 下载并校验（§12.1 第 8 步）。
node --input-type=module -e "
import { prepareMediaBrowser } from '$edition_root/tools/build/prepare-studio-resources.mjs'
await prepareMediaBrowser(process.argv[1], process.argv[2])" "$build_root/media-browser" "${TOKENWORKS_MEDIA_CACHE:-$edition_root/.local/downloads/media}"

version_dir="$build_root/version"
node tools/build/build-runtime.mjs assemble \
  --desktop-runtime "$dsh_dir" --primary-runtime "$runtime_dir/primary-runtime" --node "$node_dir" \
  --media-browser "$build_root/media-browser" --out "$version_dir" --version "$build_version"
node tools/build/build-runtime.mjs verify "$version_dir"

# 探针与检查（§12.1 第 12 步）：Runtime 单测、纯 Node 冒烟、命令往返。
node --test tools/test/runtime-cli.test.mjs tools/test/runtime-update.test.mjs tools/test/runtime-gating.test.mjs \
  tools/test/runtime-package.test.mjs tools/test/runtime-plugin.test.mjs tools/test/install-script.test.mjs
node tools/probes/smoke-runtime.mjs "$version_dir/runtime/dsh"
node tools/probes/probe-runtime-cli.mjs "$version_dir/runtime/dsh"

artifacts="$edition_root/.local/runtime-artifacts"
mkdir -p "$artifacts"
archive="$artifacts/tokenworks-runtime-$build_version-linux-x64.tar.zst"
# TOKENWORKS_CHECK_DETERMINISTIC=1：同一棵版本目录再打一遍，两次的摘要必须相同（发版前自检）。
package_options=(--out "$archive")
if [ "${TOKENWORKS_CHECK_DETERMINISTIC:-}" = 1 ]; then package_options+=(--check-deterministic); fi
node tools/build/build-runtime.mjs package "$version_dir" "${package_options[@]}"

# 真实包的验收：解包、安装、清单核对、启动、状态、停止。
node tools/probes/probe-runtime-package.mjs "$archive"

mkdir -p "$checkout/.local"
node -e 'const [file, upstream, runtime, version, archive] = process.argv.slice(1)
require("node:fs").writeFileSync(file, JSON.stringify({ upstream, runtime, version, archive }, null, 4) + "\n")' \
  "$checkout/.local/runtime-build.json" "$upstream_root" "$version_dir/runtime/dsh" "$build_version" "$archive"
printf 'runtime package: %s\n' "$archive"
