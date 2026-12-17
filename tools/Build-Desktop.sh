#!/usr/bin/env bash
# Build the unsigned school edition on a native Linux x64 or macOS arm64 host.
# TOKENWORKS_IDENTITY=release builds the identity that installs over the old app; unset is the isolated development identity.
# TOKENWORKS_RELEASE=1 builds the signed and notarized school release instead (see ci/build-desktop-release.sh).
set -euo pipefail
edition_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
upstream_root=$(cd -- "${1:?Pass the pinned official checkout}" && pwd -P)
build_version=${2:?Pass an explicit development build version}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) target=linux-x64 ;;
  Darwin-arm64) target=mac-arm64 ;;
  *) echo 'Linux x64 or macOS arm64 host required' >&2; exit 1 ;;
esac
cd "$edition_root"
# 源码快照之前的检出：.local/desktop-build.json 写在这里（下面 edition_root 会换成快照）。
checkout=$edition_root
[[ $(node --version) == "v$(node -p "require('./desktop.lock.json').node")" ]] || { echo 'Pinned Node version required' >&2; exit 1; }
# macOS takes Node from the developer's version manager, so the executable itself is checked against the official archive's bin/node.
if [[ $target == mac-arm64 ]]; then
  [[ $(shasum -a 256 "$(node -p 'process.execPath')" | cut -d' ' -f1) == "$(node -p "require('./desktop.lock.json').nodeMacArm64BinarySHA256")" ]] || { echo 'Node executable does not match the pinned official build' >&2; exit 1; }
fi
[[ $(pnpm --version) == "$(node -p "require('./desktop.lock.json').pnpm")" ]] || { echo 'Pinned pnpm version required' >&2; exit 1; }
[[ $(git -C "$upstream_root" rev-parse HEAD) == "$(node -p "require('./desktop.lock.json').commit")" ]] || { echo 'Official source commit mismatch' >&2; exit 1; }
if [[ -e "$edition_root/.git" ]]; then
  # 每次打包导出一份源码快照 .local/src-*，校园构建目录也建在里面，一份约 3 GB；.local/ 不被 git clean 清理，
  # 不删就每打一次包多一份（11-20 Linux 检查机因此写满磁盘）。同一个检出同时只有一个作业，之前留下的都可以删。
  if [[ -d "$edition_root/.local" ]]; then
    find "$edition_root/.local" -mindepth 1 -maxdepth 1 -type d -name 'src-*' -exec rm -rf -- {} + || echo 'Stale source snapshots under .local/ could not be removed' >&2
  fi
  edition_root=$(node tools/build/export-desktop-source.mjs "$edition_root")
  cd "$edition_root"
fi
node tools/upstream/audit-eduwork-distribution.mjs --root "$edition_root" --edition tokenworks --verify-receipt
node --test tools/test/source-receipt.test.mjs
node tools/upstream/check-sources.mjs "$edition_root"
if [[ ${TOKENWORKS_RELEASE:-0} == 1 ]]; then
  # 正式版从锁定提交的干净树开始：清掉之前作业可能留下的改动和未跟踪文件（包括忽略的构建产物），再打补丁。
  git -C "$upstream_root" reset -q --hard "$(node -p "require('./desktop.lock.json').commit")"
  git -C "$upstream_root" clean -q -ffdx
fi
# 合并请求按文本合并补丁：这里核对它仍能应用到锁定提交，并且与重新生成的结果逐字节相同（tools/build/desktop-patch.mjs）。
# 正式版从已经这样核对过的 dev 构建，不在发版当口再加一道可能误报的检查。
if [[ ${TOKENWORKS_RELEASE:-0} != 1 ]]; then
  node tools/build/desktop-patch.mjs verify --root "$edition_root" --upstream "$upstream_root"
fi
if ! git -C "$upstream_root" apply --reverse --check "$edition_root/edition/desktop/deepseek.patch" 2>/dev/null; then
  git -C "$upstream_root" apply --check "$edition_root/edition/desktop/deepseek.patch"
  git -C "$upstream_root" apply "$edition_root/edition/desktop/deepseek.patch"
fi
pnpm --dir "$upstream_root" install --frozen-lockfile
node tools/build/prepare-desktop-dev.mjs "$upstream_root"
# 自动电脑操作助手的学校名称（edition/desktop/cua-rebrand.json），只改名字和 bundle id 这类元数据。
node tools/build/cua-rebrand.mjs apply "$upstream_root"
# macOS 辅助应用要在打包前单独构建（正式版签名并公证），官方 CI 也是这样；缺了它开关打不开。
if [[ $target == mac-arm64 ]]; then bash tools/build/build-cua-macos-helper.sh "$upstream_root"; fi
mkdir -p .local
build_root=$(mktemp -d "$edition_root/.local/$target-build-XXXXXX")
export TOKENWORKS_EDITION_ROOT="$edition_root" TOKENWORKS_CAMPUS_DIR="$build_root/campus" TOKENWORKS_DESKTOP=1
export DSH_GATE_CONCURRENCY=2 DSH_GATE_FAIL_FAST=1
if [[ ${TOKENWORKS_RELEASE:-0} == 1 ]]; then
  [[ ${TOKENWORKS_IDENTITY:-} == release || ${TOKENWORKS_IDENTITY:-} == nightly ]] || { echo 'TOKENWORKS_RELEASE=1 requires TOKENWORKS_IDENTITY=release or nightly' >&2; exit 1; }
  pnpm --dir "$upstream_root/apps/desktop" exec tsx scripts/package-target.ts "$target" --build-version "$build_version"
  output_dir=artifacts
else
  pnpm --dir "$upstream_root/apps/desktop" exec tsx scripts/package-target.ts "$target" --unsigned --build-version "$build_version"
  output_dir=unsigned-artifacts
fi
# 与 Build-Desktop.ps1 相同格式的构建记录：node tools/checks.mjs run campus 不带 --upstream/--campus 时从这里找目录，
# Mac 上不必重新构建就能单独运行校园检查。打包一完成就写（在检查之前），检查失败了也能单独重跑。只在非正式构建写，正式版的产出不变。
if [[ ${TOKENWORKS_RELEASE:-0} != 1 ]]; then
  mkdir -p "$checkout/.local"
  node -e 'const [file, upstream, campus, source, pnpm] = process.argv.slice(1)
require("node:fs").writeFileSync(file, JSON.stringify({ upstream, campus, source, node: process.execPath, pnpm }, null, 4) + "\n")' \
    "$checkout/.local/desktop-build.json" "$upstream_root" "$TOKENWORKS_CAMPUS_DIR" "$edition_root" "$(command -v pnpm)"
fi
# Packaging built only the artifacts; the official type check of tests and scripts runs beside the school checks.
check_log="$build_root/build-check.log"
pnpm --dir "$upstream_root" run build:check >"$check_log" 2>&1 &
check_pid=$!
trap 'kill "$check_pid" 2>/dev/null || true' EXIT
node --test tools/test/distribution-policy.test.mjs tools/test/signed-test-package.test.mjs tools/test/source-registration.test.mjs tools/test/desktop-login-copy.test.mjs
# 合并请求的 Linux 检查（check:campus:linux 设 TOKENWORKS_CAMPUS_CHECKS=1）另跑统一清单的完整校园组，含运行时探针
# （无显示的 Linux 上由调用方 xvfb-run 提供显示）。21 个探针在 Mac 和 Linux 上都跑，没有按平台跳过的。
# 测试包和正式版不设这个变量，行为不变。Mac 本机要跑同样的检查也可以设它，或者构建完再单独运行 node tools/checks.mjs run campus。
if [[ ${TOKENWORKS_CAMPUS_CHECKS:-0} == 1 && ${TOKENWORKS_RELEASE:-0} != 1 ]]; then
  node tools/checks.mjs run campus --upstream "$upstream_root" --campus "$TOKENWORKS_CAMPUS_DIR"
fi
artifacts="$upstream_root/apps/desktop/.desktop-build/targets/$target/$output_dir"
if [[ $target == mac-arm64 ]]; then
  product=$(node --input-type=module -e "import { desktopIdentity } from './tools/build/desktop-identity.mjs'; console.log(desktopIdentity().productName)")
  node tools/probes/smoke-campus-runtime.mjs "$artifacts/mac-arm64/$product.app/Contents"
else
  node tools/probes/smoke-campus-runtime.mjs "$artifacts/linux-unpacked"
fi
if ! wait "$check_pid"; then cat "$check_log"; echo 'Official build:check failed' >&2; exit 1; fi
cat "$check_log"
printf '%s package: %s\n' "$target" "$artifacts"
