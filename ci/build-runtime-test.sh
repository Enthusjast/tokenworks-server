#!/usr/bin/env bash
# 无头 Runtime 的 Linux x64 构建（docs/planning/TOKENWORKS-RUNTIME.md §12）。
# 标签流水线（v<productVersion>）出正式版；其他情况出 <productVersion>-test.<日期>.<流水线>.<作业> 的未签名测试包，只归档、不发布。
# 产物：<输出目录>/publish/tokenworks-runtime-<版本>-linux-x64.tar.zst 与 .sha256；evidence/ 里是来源回执与锁文件。
# 不需要显示器：构建、探针和检查都是纯 Node（tools/Build-Runtime.sh）。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p "${1:?Pass output directory}"
output=$(cd "$1" && pwd -P)
lock() { python3 -c 'import json,sys; print(json.load(open("desktop.lock.json"))[sys.argv[1]])' "$1"; }
version=$(lock productVersion)
[[ $version =~ ^0\.(2\.2[0-9][0-9]|3\.[1-9][0-9]*)$ ]] || { echo "desktop.lock.json productVersion $version is not a new-base release" >&2; exit 1; }
[[ -z ${CI_COMMIT_TAG:-} || $CI_COMMIT_TAG == "v$version" ]] || { echo "Tag $CI_COMMIT_TAG does not match productVersion $version" >&2; exit 1; }
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo 'Linux x64 runner required' >&2; exit 1 ;;
esac
# 工具链装在本作业的临时目录（与 ci/build-desktop-release.sh 相同：锁定的 Node 按锁文件核对后重新解压，pnpm 每次重装）。
job_tools=$(mktemp -d "${TMPDIR:-/tmp}/tokenworks-runtime-tools.XXXXXX")
trap 'rm -rf "$job_tools"' EXIT
release_cache="$HOME/tokenworks-release-cache"
mkdir -p "$release_cache"
source tools/build/pinned-node.sh
use_pinned_node "$job_tools" "$release_cache" "$HOME/tokenworks-toolchain"
tools="$job_tools/pnpm"
pnpm_bin=$(node tools/build/pinned-toolchain.mjs pnpm --prefix "$tools" --fresh)
export PATH="$pnpm_bin:$PATH"

if [[ -n ${CI_COMMIT_TAG:-} ]]; then
  build_version=$version
else
  build_version="$version-test.$(date -u +%Y%m%d).${CI_PIPELINE_IID:-0}.${CI_JOB_ID:-$(date +%s)}"
fi
# 正式构建不复用校园插件构建缓存；学校真实 OIDC 客户端 ID 不进包，只经签名配置下发。
unset TOKENWORKS_CLIENT_ID TOKENWORKS_CAMPUS_BUILD_CACHE
export DSH_DESKTOP_PACKAGE_CACHE_DIR="$release_cache/runtime"
export TOKENWORKS_MEDIA_CACHE="$release_cache/media"
export TOKENWORKS_NODE_CACHE="$release_cache/node"
export TOKENWORKS_RELEASE=1

# 锁定的官方提交：与正式版共用本机裸镜像与核对脚本（tools/build/upstream-checkout.mjs）。
upstream="$PWD/.local/dsh-runtime"
rm -rf "$upstream"
node tools/build/upstream-checkout.mjs --dest "$upstream" >/dev/null
bash tools/Build-Runtime.sh "$upstream" "$build_version"

archive="$PWD/.local/runtime-artifacts/tokenworks-runtime-$build_version-linux-x64.tar.zst"
[[ -f $archive && -f $archive.sha256 ]] || { echo "Expected $archive and its .sha256" >&2; exit 1; }
# evidence/ 也清掉：上次作业留下的证据不能随本次归档。
rm -rf "$output/publish" "$output/evidence"
mkdir -p "$output/publish" "$output/evidence"
cp "$archive" "$archive.sha256" "$output/publish/"
# source-receipt.json 不提交；Build-Runtime.sh 导出源码快照 .local/src-* 时在快照里生成，构建审计核对的就是那一份。
receipts=(.local/src-*/source-receipt.json)
[[ ${#receipts[@]} -eq 1 && -f ${receipts[0]} ]] || { echo "Expected one source snapshot receipt, found: ${receipts[*]}" >&2; exit 1; }
cp "${receipts[0]}" desktop.lock.json "$output/evidence/"
printf '%s\n' "$build_version" > "$output/publish/version.txt"
printf 'runtime package: %s\n' "$output/publish/$(basename "$archive")"
