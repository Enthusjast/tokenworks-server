#!/usr/bin/env bash
# 新底座（0.2.201 起）macOS arm64 与 Linux x64 正式版。见 docs/official-desktop/CICD.md「正式版」。
# macOS 用 Runner 钥匙串里的 Developer ID 证书签名（与旧流程相同，不导出 .p12），公证用 notarytool 配置
# （默认 tokenworks-notary）；SIGN_IDENTITY、NOTARY_PROFILE 可覆盖。Linux 的 AppImage 没有代码签名，正式版与测试包的区别是正式身份和自带更新源。
# 版本：标签流水线用 productVersion；其他情况（受保护 dev 上设 BUILD_RELEASE_DESKTOP=1 的演练、本机）出
# <productVersion>-test.<日期>.<流水线>.<作业> 的签名演练包，只归档、不发布。
# 产物归档到 Runner 的 ~/tokenworks-releases/<版本>/；上传云盘、写更新源由发布脚本完成。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p "${1:?Pass output directory}"
output=$(cd "$1" && pwd -P)
lock() { python3 -c 'import json,sys; print(json.load(open("desktop.lock.json"))[sys.argv[1]])' "$1"; }
version=$(lock productVersion)
[[ $version =~ ^0\.(2\.2[0-9][0-9]|3\.[1-9][0-9]*)$ ]] || { echo "desktop.lock.json productVersion $version is not a new-base release" >&2; exit 1; }
[[ -z ${CI_COMMIT_TAG:-} || $CI_COMMIT_TAG == "v$version" ]] || { echo "Tag $CI_COMMIT_TAG does not match productVersion $version" >&2; exit 1; }
# 正式版不信任检出目录 .local/ 里各作业共用的缓存（GIT_CLEAN_FLAGS 保留它，未受保护的作业也能写）：
# 工具链每次重建在本作业的临时目录，包缓存用只给正式版作业的 ~/tokenworks-release-cache。
job_tools=$(mktemp -d "${TMPDIR:-/tmp}/tokenworks-release-tools.XXXXXX")
trap 'rm -rf "$job_tools"' EXIT
release_cache="$HOME/tokenworks-release-cache"
mkdir -p "$release_cache"

# 锁定的 Node：归档按 desktop.lock.json 核对后每次重新解压到本作业的临时目录（审计 2026-11-24 L21），Mac 另核对 bin/node；
# 缓存里没有或对不上时先用 mini 上手放的归档（见 docs/ops/MAC-RUNNER.md），再从 nodejs.org 下载（tools/build/pinned-node.sh，posix 共用一份）。
# 这一步之前不执行 PATH 上的 node。
source tools/build/pinned-node.sh
use_pinned_node "$job_tools" "$release_cache" "$HOME/tokenworks-toolchain"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    target=mac-arm64
    # 非交互 SSH 没有 Homebrew 路径（放在锁定的 Node 之后、系统路径之前，与原来相同）。
    export PATH="$PINNED_NODE_BIN:/opt/homebrew/bin:$PATH"
    # 官方打包里 @electron/osx-sign 经 PATH 调 codesign，遇到「The timestamp service is not available.」不重试，
    # 11-30 两次 nightly 因此失败。这里放一个同名包装：只在这条报错时重试，其余结果原样返回。
    mkdir "$job_tools/codesign-retry"
    cat > "$job_tools/codesign-retry/codesign" <<'SHIM'
#!/bin/bash
for attempt in 1 2 3 4 5; do
  { err=$(/usr/bin/codesign "$@" 2>&1 1>&3 3>&-); status=$?; } 3>&1
  if (( status == 0 )) || [[ $err != *'timestamp service is not available'* ]] || (( attempt == 5 )); then
    [[ -n $err ]] && printf '%s\n' "$err" >&2
    exit "$status"
  fi
  echo "codesign：时间戳服务不可用，$((attempt * 10)) 秒后重试（${attempt}/4）" >&2
  sleep $((attempt * 10))
done
SHIM
    chmod +x "$job_tools/codesign-retry/codesign"
    export PATH="$job_tools/codesign-retry:$PATH"
    identity=${SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"Developer ID Application: \([^"]*\)".*/\1/p' | head -1)}
    identity=${identity#Developer ID Application: }
    [[ $identity =~ \(([A-Z0-9]{10})\)$ ]] || { echo '钥匙串里找不到 Developer ID Application 证书（或 SIGN_IDENTITY 缺团队号）' >&2; exit 1; }
    export DSH_DESKTOP_MACOS_SIGNING_IDENTITY=$identity DSH_DESKTOP_MACOS_TEAM_ID=${BASH_REMATCH[1]}
    export APPLE_KEYCHAIN_PROFILE=${NOTARY_PROFILE:-tokenworks-notary}
    unset CSC_LINK CSC_KEY_PASSWORD APPLE_KEYCHAIN
    ;;
  Linux-x86_64)
    target=linux-x64
    ;;
  *) echo 'macOS arm64 or Linux x64 host required' >&2; exit 1 ;;
esac
# pnpm 装在本作业的临时目录（作业结束随 $job_tools 删除），不放进未受保护作业也能写的 .local/（审计 1215 R6 D7）；
# 每次重装并把 integrity 钉到锁文件（tools/build/pinned-toolchain.mjs，与 Windows 和测试包共用一份）。
tools="$job_tools/pnpm"
# 旧版本装在 .local/release-tools，留下的那份不再使用，顺手删掉。
rm -rf "$PWD/.local/release-tools"
pnpm_bin=$(node tools/build/pinned-toolchain.mjs pnpm --prefix "$tools" --fresh)
export PATH="$pnpm_bin:$PATH"

channel=stable identity_kind=release artifact=TokenWorks
if [[ -n ${CI_COMMIT_TAG:-} ]]; then
  build_version=$version
elif [[ ${CI_PIPELINE_SOURCE:-} == schedule && ${BUILD_NIGHTLY_DESKTOP:-} == 1 ]]; then
  channel=nightly identity_kind=nightly artifact=TokenWorks-Nightly
  build_version=$(node --input-type=module -e 'import { desktopUpdateConfig, nightlyBuildVersion } from "./tools/build/desktop-identity.mjs"; desktopUpdateConfig("nightly"); console.log(nightlyBuildVersion(process.argv[1]))' "$version")
else
  build_version="$version-test.$(date -u +%Y%m%d).${CI_PIPELINE_IID:-0}.${CI_JOB_ID:-$(date +%s)}"
fi
archive="${RELEASE_ARCHIVE:-$HOME/tokenworks-releases}/$build_version"
# 归档的判断、恢复、写入都在 tools/build/release-archive.mjs（与 build-desktop-release.ps1 共用，审计 1215 R6）：
# 写入的最后一步才写 <target>.done；只有属于本次构建的文件（下面的前缀）才归档和恢复，安装包缺 .sha256 即失败。
if [[ $target == mac-arm64 ]]; then prefixes=(--prefix "$artifact-$build_version-mac-arm64." --prefix "$channel-mac.yml")
else prefixes=(--prefix "$artifact-$build_version-linux-x86_64.AppImage" --prefix "$channel-linux.yml"); fi
archive_args=(--archive "$archive" --target "$target" "${prefixes[@]}" --version "$build_version" --output "$output")
archive_status=$(node tools/build/release-archive.mjs status "${archive_args[@]}")
case $archive_status in
  done)
    # 标签和 nightly 的版本号在重试时不变：上次已签名归档、只是上传失败（如 11-30 云盘资料库未建），
    # 重试就从归档恢复 publish/、evidence/ 和 version.txt，交给下一步 upload-release.ps1 补传，不重新构建。
    # 上传脚本不替换云盘上已有的文件，并逐个读回核对。演练包的版本号带作业编号，不会走到这里。
    if [[ -z ${CI_COMMIT_TAG:-} && $channel != nightly ]]; then
      echo "Release $build_version for $target is already archived at $archive; remove it first to rebuild" >&2; exit 1
    fi
    node tools/build/release-archive.mjs restore "${archive_args[@]}" >/dev/null
    exit 0
    ;;
  incomplete)
    # 上次作业写归档写到一半被杀：不重建、不上传，人工核对后补 $target.done 或删掉重建。
    echo "Release $build_version has files for $target at $archive but no $target.done: check them by hand, then add $target.done or remove them to rebuild; not rebuilding or uploading" >&2; exit 1
    ;;
  absent) ;;
  *) echo "Unexpected release archive status: $archive_status" >&2; exit 1 ;;
esac
# 学校真实 OIDC 客户端 ID 不进安装包，只经签名配置下发；正式构建绝不复用校园插件构建缓存。
unset TOKENWORKS_CLIENT_ID TOKENWORKS_CAMPUS_BUILD_CACHE
export DSH_DESKTOP_PACKAGE_CACHE_DIR="$release_cache/runtime"
export TOKENWORKS_MEDIA_CACHE="$release_cache/media"
export TOKENWORKS_RELEASE=1 TOKENWORKS_IDENTITY="$identity_kind"
TOKENWORKS_UPDATE_BASE_URL=$(node -p "require('./edition/publisher/desktop-updates.json').baseURL")
export TOKENWORKS_UPDATE_BASE_URL

upstream="$PWD/.local/dsh-release"
rm -rf "$upstream"
# 锁定的官方提交经正式版专用的本机裸镜像检出（~/tokenworks-release-cache/upstream/deepseek-harness.git，不与 .local/ 或
# 未受保护作业共用），镜像缺这个提交时才走 HTTP/1.1 带重试向 GitHub 拉，检出后核对提交号（tools/build/upstream-checkout.mjs）。
# OFFICIAL_SOURCE_CHECKOUT：从本机已有的官方仓库克隆（须含锁定提交），省去访问 GitHub。
if [[ -n ${OFFICIAL_SOURCE_CHECKOUT:-} ]]; then checkout_args=(--from "$OFFICIAL_SOURCE_CHECKOUT")
else
  mirror="${TOKENWORKS_UPSTREAM_MIRROR:-$release_cache/upstream/deepseek-harness.git}"
  checkout_args=(--mirror "$mirror")
fi
node tools/build/upstream-checkout.mjs --dest "$upstream" "${checkout_args[@]}" >/dev/null
if [[ $target == linux-x64 ]]; then xvfb-run -a bash tools/Build-Desktop.sh "$upstream" "$build_version"
else bash tools/Build-Desktop.sh "$upstream" "$build_version"; fi

artifacts="$upstream/apps/desktop/.desktop-build/targets/$target/artifacts"
# evidence/ 也清掉：上次作业留下的证据不能随本次归档（与 build-desktop-release.ps1 相同）。
rm -rf "$output/publish" "$output/evidence"
mkdir -p "$output/publish" "$output/evidence"
if [[ $target == mac-arm64 ]]; then
  for file in "$artifact-$build_version-mac-arm64.dmg" "$artifact-$build_version-mac-arm64.zip" "$artifact-$build_version-mac-arm64.zip.blockmap" "$channel-mac.yml"; do
    cp "$artifacts/$file" "$output/publish/"
  done
  xcrun stapler validate "$output/publish/$artifact-$build_version-mac-arm64.dmg"
  spctl --assess --type open --context context:primary-signature -v "$output/publish/$artifact-$build_version-mac-arm64.dmg"
else
  cp "$artifacts/$artifact-$build_version-linux-x86_64.AppImage" "$output/publish/"
  if [[ $channel == stable ]]; then cp "$artifacts/stable-linux.yml" "$output/publish/"; fi
  xvfb-run -a node tools/probes/smoke-appimage-launch.mjs "$output/publish/$artifact-$build_version-linux-x86_64.AppImage" "$upstream" "$output/evidence"
fi
# source-receipt.json 不再提交（.gitignore）；Build-Desktop.sh 导出源码快照 .local/src-* 时在快照里生成，
# 构建审计核对的就是那一份。开头已清掉旧快照，所以这里应恰好有一份。
receipts=(.local/src-*/source-receipt.json)
[[ ${#receipts[@]} -eq 1 && -f ${receipts[0]} ]] || { echo "Expected one source snapshot receipt, found: ${receipts[*]}" >&2; exit 1; }
cp "${receipts[0]}" desktop.lock.json "$output/evidence/"
# 给安装包写 .sha256，publish/ 里有不属于本次构建的文件就失败，写 version.txt，归档 publish/ 与 evidence/，最后写 $target.done。
node tools/build/release-archive.mjs write "${archive_args[@]}" >/dev/null
