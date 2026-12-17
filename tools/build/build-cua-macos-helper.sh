#!/usr/bin/env bash
# 构建「自动电脑操作」的 macOS 辅助应用，放进官方检出的 packages/computer-use/cua-macos/native/bin/darwin-arm64，
# 由随后的 package-target.ts 打进 app.asar.unpacked。官方 CI 在桌面打包之前单独做这一步
# （scripts/cua-helper/package.ts + stage.ts），它依赖临时 .p12 钥匙串，学校用 Runner 自己的钥匙串，所以这里直接调用
# 官方的 build_app.py，再用 ci/notarize-macos.sh 公证。缺了它，开关一打开就报“设置未保存”（0.3.1、0.3.2，12-15 查明）。
#
#   bash tools/build/build-cua-macos-helper.sh <官方检出>
#
# TOKENWORKS_RELEASE=1：用 DSH_DESKTOP_MACOS_SIGNING_IDENTITY（ci/build-desktop-release.sh 设的「名称 (团队号)」）签名，
#   公证配置取 APPLE_KEYCHAIN_PROFILE；打包时 macos-runtime.ts 还会核对它已公证、团队号一致。
# 否则：ad-hoc 签名，只给内部测试包用，系统授权在每次重装后要重新给。
# 名字和 bundle id 由 tools/build/cua-rebrand.mjs apply 先改好，这里核对。
set -euo pipefail
edition_root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
upstream=$(cd -- "${1:?Pass the official checkout}" && pwd -P)
native="$upstream/packages/computer-use/cua-macos/native"
output="$native/bin/darwin-arm64"
application_name=$(node -p "require('$edition_root/edition/desktop/cua-rebrand.json').applicationName")
expected_id=$(node -p "require('$edition_root/edition/desktop/cua-rebrand.json').plist.find(e => e.key === 'CFBundleIdentifier').school")

if [[ ${TOKENWORKS_RELEASE:-0} == 1 ]]; then
  [[ -n ${DSH_DESKTOP_MACOS_SIGNING_IDENTITY:-} && -n ${DSH_DESKTOP_MACOS_TEAM_ID:-} ]] || { echo 'cua helper: signing identity and team are not set' >&2; exit 1; }
  identity="Developer ID Application: $DSH_DESKTOP_MACOS_SIGNING_IDENTITY"
else
  identity=-
fi

# 每次从空目录开始：build_app.py 会沿用目录里同内容的旧版本，不同身份签过的旧版本不能混进来。
rm -rf "$native/bin"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/tokenworks-cua-helper.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
xcrun python3 "$native/build_app.py" --arch arm64 --scratch-path "$scratch/swift" --output-directory "$output" --identity "$identity"

bundle=$(node -p "require('$output/current.json').bundle")
[[ $bundle =~ ^[0-9a-f]{64}$ ]] || { echo "cua helper: unexpected receipt bundle $bundle" >&2; exit 1; }
application="$output/$bundle/$application_name"
[[ -d $application ]] || { echo "cua helper: $application is missing" >&2; exit 1; }
actual_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$application/Contents/Info.plist")
[[ $actual_id == "$expected_id" ]] || { echo "cua helper: bundle id is $actual_id, expected $expected_id (run tools/build/cua-rebrand.mjs apply first)" >&2; exit 1; }
codesign --verify --deep --strict "$application"
lipo -verify_arch arm64 "$application/Contents/MacOS/dsh-cua-native"

if [[ ${TOKENWORKS_RELEASE:-0} == 1 ]]; then
  team=$(codesign -dv "$application" 2>&1 | sed -n 's/^TeamIdentifier=//p')
  [[ $team == "$DSH_DESKTOP_MACOS_TEAM_ID" ]] || { echo "cua helper: signed by team $team, expected $DSH_DESKTOP_MACOS_TEAM_ID" >&2; exit 1; }
  # 公证、钉票据、Gatekeeper 验证。
  NOTARY_PROFILE=${APPLE_KEYCHAIN_PROFILE:-tokenworks-notary} bash "$edition_root/ci/notarize-macos.sh" "$application"
  spctl --assess --type execute --verbose=4 "$application"
  # 钉票据会在包里加文件，目录名（内容摘要）就不对了。照官方 payload.ts 的 sealCuaApplication：
  # 按钉好票据后的内容重算摘要，挪到新目录，改写 current.json，删掉其余版本。摘要算法用 build_app.py 自己的。
  sealed=$(xcrun python3 -c 'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); from build_app import bundle_digest; print(bundle_digest(Path(sys.argv[2])))' "$native" "$application")
  if [[ $sealed != "$bundle" ]]; then
    mkdir "$output/$sealed"
    mv "$application" "$output/$sealed/"
    for entry in "$output"/*; do
      [[ $(basename "$entry") == "$sealed" || $(basename "$entry") == current.json ]] || rm -rf "$entry"
    done
    printf '{"bundle":"%s"}\n' "$sealed" > "$output/current.json"
    bundle=$sealed application="$output/$sealed/$application_name"
  fi
  xcrun stapler validate "$application"
fi
printf 'cua helper: %s (%s)\n' "$application" "$actual_id"
