#!/usr/bin/env bash
# 公证已签名的词元工坊 .app 或 .dmg，把公证票据钉进去，最后用 Gatekeeper 验证。
#
#   ci/notarize-macos.sh <App.app | 安装包.dmg>
#
# 凭据二选一：
#   本机：NOTARY_PROFILE=tokenworks-notary（xcrun notarytool store-credentials 保存的配置）
#   CI：  APPLE_API_KEY（.p8 文件路径）、APPLE_API_KEY_ID、APPLE_API_ISSUER
# 上传与查询要访问 appstoreconnect.apple.com；notarytool 按系统网络设置联网。
set -euo pipefail
app=${1:?用法：notarize-macos.sh <App.app | 安装包.dmg>}
[[ -e $app ]] || { echo "找不到 $app" >&2; exit 1; }

if [[ -n ${APPLE_API_KEY:-} ]]; then
  auth=(--key "$APPLE_API_KEY" --key-id "${APPLE_API_KEY_ID:?}" --issuer "${APPLE_API_ISSUER:?}")
else
  auth=(--keychain-profile "${NOTARY_PROFILE:-tokenworks-notary}")
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ $app == *.dmg ]]; then
  zip=$app   # DMG 直接提交
  codesign --verify "$app"
else
  zip="$work/$(basename "$app" .app).zip"
  codesign --verify --deep --strict "$app"
  ditto -c -k --keepParent "$app" "$zip"
fi

echo "== 提交公证（$(du -h "$zip" | cut -f1)）"
# notarytool 出错时把错误写进 JSON 输出；不先接住就会被 set -e 静默退出。
# 上传走 AWS S3（约 700 MB）。默认的 S3 传输加速节点在校园网下常超时，NOTARY_S3_ACCELERATION=0 改走普通 S3。
upload=()
[[ ${NOTARY_S3_ACCELERATION:-1} == 0 ]] && upload+=(--no-s3-acceleration)
failed() { echo "公证提交失败。网络超时可直接重试（上传阶段超时可加 NOTARY_S3_ACCELERATION=0）；提示找不到凭据时先运行 xcrun notarytool store-credentials ${NOTARY_PROFILE:-tokenworks-notary}；SSH 登录时先运行 security unlock-keychain ~/Library/Keychains/login.keychain-db" >&2; exit 1; }
# 先只上传、拿到编号，再按编号等结果：json 输出不带上传进度。
# notarytool 只在终端里刷新进度，用 script 给它一个伪终端，再由 notary-progress.py 补上速度和剩余时间。
log="$work/submit.log"
script -q /dev/null xcrun notarytool submit "$zip" "${auth[@]}" ${upload[@]+"${upload[@]}"} --no-wait </dev/null \
  | python3 -u "$(dirname "$0")/notary-progress.py" "$log" || { echo "-- notarytool 原始输出（最后 20 行）" >&2; tr '\r' '\n' <"$log" | grep -v '^[[:space:]]*$' | tail -20 >&2; failed; }
submission=$(grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' "$log" | head -1) || true
[[ -n $submission ]] || failed
echo "== 已上传，等待苹果处理（${submission}）"
# 等待中断时公证仍在苹果那边进行，可用 xcrun notarytool wait <编号> 接着等。
result=$(xcrun notarytool wait "$submission" "${auth[@]}" --output-format json 2>&1) || true
echo "$result"
field() { sed -nE "s/.*\"$1\":\"([^\"]*)\".*/\1/p" <<<"$result"; }
outcome=$(field status)
if [[ $outcome != Accepted ]]; then
  echo "公证未通过（${outcome:-未知}），日志：" >&2
  [[ -n $submission ]] && xcrun notarytool log "$submission" "${auth[@]}" >&2 || true
  exit 1
fi

echo "== 钉入票据并验证"
xcrun stapler staple "$app"
xcrun stapler validate "$app"
if [[ $app == *.dmg ]]; then
  spctl -a -vv -t open --context context:primary-signature "$app"
else
  spctl -a -vv -t exec "$app"
fi
echo "公证完成：$app"
