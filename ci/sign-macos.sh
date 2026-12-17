#!/usr/bin/env bash
# 用 Developer ID 给词元工坊 .app 签名（Hardened Runtime + 时间戳），供公证使用。
#
#   ci/sign-macos.sh <App.app> "<Developer ID Application: …>" [钥匙串]
#
# 由内向外签：先签所有 Mach-O 文件（Python、FFmpeg、.node、.dylib、内置浏览器等），
# 再按路径由深到浅签各个 .framework / .app，最后签主程序。EduWork 构建出来的是 ad-hoc 签名，
# 这里全部用 --force 覆盖。
set -euo pipefail
app=${1:?用法：sign-macos.sh <App.app> <identity> [keychain]}
identity=${2:?缺少签名身份}
keychain=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
entitlements="$here/macos-entitlements.plist"
[[ -d $app ]] || { echo "找不到 $app" >&2; exit 1; }

args=(--force --timestamp --options runtime --sign "$identity")
[[ -n $keychain ]] && args+=(--keychain "$keychain")

# Apple 时间戳服务偶尔不可用，失败时重试。codesign 按系统网络设置联网，不读 http_proxy。
# Sparkle 自带的组件（Installer.xpc、Downloader.xpc、Autoupdate、Updater.app）不加宿主的 entitlements，
# 保留各自原有的（Downloader.xpc 的沙盒与网络权限），见 Sparkle 文档「Code Signing」。
sign() {
  local attempt extra=(--entitlements "$entitlements")
  [[ $1 == */Sparkle.framework/* || $1 == */Sparkle.framework ]] && extra=(--preserve-metadata=entitlements)
  for attempt in 1 2 3 4 5; do
    codesign "${args[@]}" "${extra[@]}" "$1" && return 0
    echo "重试（${attempt}）：$1" >&2; sleep $((attempt * 3))
  done
  return 1
}

# 由深到浅排序（按路径中 / 的数量）。
by_depth() { awk -F/ '{ print NF "\t" $0 }' | sort -rn -k1,1 | cut -f2-; }

echo "== Mach-O 文件"
count=0
while IFS= read -r file; do
  # 跳过 bundle 自己的主程序（随 bundle 一起签）与非 Mach-O 文件。
  case $file in */Contents/MacOS/*) continue ;; esac
  # Framework 的主程序（X.framework/Versions/<版本>/X）只能随 Framework 一起签。
  if [[ $file =~ /([^/]+)\.framework/Versions/[^/]+/([^/]+)$ && ${BASH_REMATCH[1]} == "${BASH_REMATCH[2]}" ]]; then continue; fi
  file -b "$file" | grep -q 'Mach-O' || continue
  sign "$file"
  count=$((count + 1))
done < <(find "$app" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.so' -o -name '*.node' \) ! -path '*/_CodeSignature/*' | by_depth)
echo "已签 $count 个文件"

echo "== Framework、插件与内嵌 App"
while IFS= read -r bundle; do
  [[ $bundle == "$app" ]] && continue
  sign "$bundle"
done < <(find "$app" -depth \( -name '*.framework' -o -name '*.app' -o -name '*.xpc' -o -name '*.appex' -o -name '*.plugin' -o -name '*.docktileplugin' -o -name '*.bundle' \) -type d | by_depth)

echo "== 主程序"
sign "$app"
codesign --verify --deep --strict --verbose=2 "$app"
echo "签名完成：$app"
