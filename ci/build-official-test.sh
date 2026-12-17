#!/usr/bin/env bash
set -euo pipefail
if [[ "${CODESIGN:-}" == 1 || "${UPLOAD_TEST:-}" == 1 || -n "${ARCHIVED_TEST_VERSION:-}" ]]; then
  echo 'Test jobs build unsigned packages and retain them on the Runner only' >&2
  exit 1
fi
cd "$(dirname "$0")/.."
unset TOKENWORKS_CLIENT_ID
export DSH_DESKTOP_PACKAGE_CACHE_DIR="$HOME/tokenworks-build-cache/runtime"
export TOKENWORKS_MEDIA_CACHE="$HOME/tokenworks-build-cache/media"
output=$(realpath -m "${1:?Pass output directory}")
# 锁定的 Node 就位之前不执行 PATH 上的 node：锁文件用 python3 读（与 ci/build-desktop-release.sh 相同）。
lock() { python3 -c 'import json,sys; print(json.load(open("desktop.lock.json"))[sys.argv[1]])' "$1"; }
# 新底座的版本号在 desktop.lock.json，VERSION 属于旧底座的正式版。
version="$(lock productVersion)-test.$(date -u +%Y%m%d).${CI_PIPELINE_IID:?}.${CI_JOB_ID:?}"
toolchain="$PWD/.local/toolchain"
# 锁定的 Node：每个作业都按锁定的 SHA-256 核对归档并重新解压（审计 2026-11-24 L21）：.local/ 跨作业保留，
# 只核对下载那一次的话，之后谁改了解压出的 node 也不会被发现。归档对不上就重新下载（tools/build/pinned-node.sh，posix 共用一份）。
source tools/build/pinned-node.sh
use_pinned_node "$toolchain" "$toolchain"
# pnpm 每次重装并把 integrity 钉到锁文件；官方源码经本机裸镜像检出并核对提交号（tools/build/，与 Windows 共用一份）。
pnpm_bin=$(node tools/build/pinned-toolchain.mjs pnpm --prefix "$toolchain" --fresh)
export PATH="$pnpm_bin:$PATH"
upstream="$PWD/.local/dsh"
# 锁文件经 tools/build/lock.mjs 读取并校验格式（这里锁定的 Node 已就位）。
commit=$(node tools/build/lock.mjs get commit)
# 官方编译缓存（只有合并请求的 check:campus:linux 设 TOKENWORKS_OFFICIAL_BUILD_CACHE；出包的作业和 build:official:linux 不设）：
# 官方源码固定放在 <缓存>/dsh，整次检查通过后记下一个键（desktop.lock.json、学校补丁、下面的版本号、Node 与 pnpm 版本）。
# 下一次键相同就不删掉重克隆，官方打包里的 pnpm run build 是增量编译，没变的部分直接跳过（12-15 一次从头编约 4 分钟）。
# 做法与 Windows 的 Build-Desktop.ps1 -OfficialBuildCache 相同；这份树和校园插件包缓存一样，只给本机合并请求检查用。
# 改了从克隆到官方编译之间任何会影响编译结果的步骤（克隆与检出、打学校补丁、pnpm install、编译参数或环境变量）时把它加一。
official_build_cache_version=3
official_build_key=
reused=0
if [[ -n ${TOKENWORKS_OFFICIAL_BUILD_CACHE:-} ]]; then
  cache_root=$(realpath -m "$TOKENWORKS_OFFICIAL_BUILD_CACHE")
  mkdir -p "$cache_root"
  # 锁一直持有到本脚本结束；另一个作业占着时退回 .local/dsh 从头编译。
  exec 9>"$cache_root/dsh.lock"
  if flock -n 9; then
    upstream="$cache_root/dsh"
    # 记下谁在用这棵树：.gitlab-ci.yml 只在 owner 是自己的作业目录时按树的路径清残留进程。
    printf '%s\n' "${CI_PROJECT_DIR:-$PWD}" > "$cache_root/owner"
    official_build_key=$(printf '%s\n' \
      "lock=$(sha256sum desktop.lock.json | cut -d' ' -f1)" \
      "patch=$(sha256sum edition/desktop/deepseek.patch | cut -d' ' -f1)" \
      "version=$official_build_cache_version" "node=$(node --version)" "pnpm=$(pnpm --version)" "os=linux-x64" | sha256sum | cut -d' ' -f1)
    # 慢的运行时探针（tools/checks.mjs 里带 reuse 的两项）按这个键和其他输入的哈希复用本机先前的通过记录，与 Windows 相同。
    export TOKENWORKS_OFFICIAL_BUILD_KEY=$official_build_key TOKENWORKS_PROBE_CACHE="$cache_root/probes"
    marker="$upstream/.git/tokenworks-official-build"
    if [[ -d $upstream ]]; then
      why=
      if [[ ! -f $marker ]]; then why='no passed-build marker'
      elif [[ $(<"$marker") != "$official_build_key" ]]; then why='marker holds another key'
      elif [[ $(git -C "$upstream" rev-parse HEAD 2>/dev/null) != "$commit" ]]; then why='HEAD is not the locked commit'
      fi
      if [[ -z $why ]]; then
        reused=1
        echo "Official build unchanged (${official_build_key:0:12}): reusing the tree that passed on this machine"
      else
        echo "Official build cache not reused ($why) for ${official_build_key:0:12}; removing it and building again"
      fi
    fi
  else
    echo 'The official build cache is in use by another job; building in .local/dsh instead' >&2
  fi
fi
if (( reused )); then
  # 上一次的安装包不能混进这次要复制和冒烟的产物；打包留下的过程记录只留两天。
  rm -rf "$upstream/apps/desktop/.desktop-build/targets/linux-x64/unsigned-artifacts"
  find "$upstream/apps/desktop/.desktop-build/packaging-runs" -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -rf {} + 2>/dev/null || true
else
# .local/ is excluded from git clean (GIT_CLEAN_FLAGS), so replace a checkout left by an earlier job.
rm -rf "$upstream"
# The mirror lives under $HOME (isolated per OS user on token-dev: gitlab-runner vs tw-protected).
mirror="${TOKENWORKS_UPSTREAM_MIRROR:-$HOME/tokenworks-build-cache/upstream/deepseek-harness.git}"
node tools/build/upstream-checkout.mjs --dest "$upstream" --mirror "$mirror" >/dev/null
fi
[[ $(git -C "$upstream" rev-parse HEAD) == "$commit" ]] || { echo 'Official checkout does not match desktop.lock.json' >&2; exit 1; }
xvfb-run -a bash tools/Build-Desktop.sh "$upstream" "$version"
# 整次构建和校园检查都通过了，这份树才可以给下一次复用。
if [[ -n $official_build_key && $reused == 0 ]]; then printf '%s\n' "$official_build_key" > "$upstream/.git/tokenworks-official-build"; fi
rm -rf "$output/publish" "$output/evidence"
mkdir -p "$output/publish"
cp "$upstream"/apps/desktop/.desktop-build/targets/linux-x64/unsigned-artifacts/*.AppImage "$output/publish/"
for package in "$output"/publish/*.AppImage; do
  (cd "$output/publish" && sha256sum "$(basename "$package")") > "$package.sha256"
  xvfb-run -a node tools/probes/smoke-appimage-launch.mjs "$package" "$upstream" "$output/evidence"
done
# 与 Windows 测试包相同，证据带上这次打包的源码回执和锁文件。Build-Desktop.sh 开头已清掉旧快照，这里应恰好有一份。
receipts=(.local/src-*/source-receipt.json)
[[ ${#receipts[@]} -eq 1 && -f ${receipts[0]} ]] || { echo "Expected one source snapshot receipt, found: ${receipts[*]}" >&2; exit 1; }
mkdir -p "$output/evidence"
cp "${receipts[0]}" "$(dirname "${receipts[0]}")/desktop.lock.json" "$output/evidence/"
printf '%s\n' "$version" > "$output/version.txt"
