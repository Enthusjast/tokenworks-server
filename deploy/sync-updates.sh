#!/usr/bin/env bash
# 在 nginx 主机上定时运行：从 tokenworks-updates 仓库同步软件更新清单、安装包跳转表与签名配置，有变化才 reload。
#
#   crontab -e
#   * * * * * $HOME/nginx/bin/sync-updates.sh >> $HOME/nginx/logs/tokenworks-updates-sync.log 2>&1
#
# 仓库布局：
#   nginx/tokenworks-updates-map.conf   安装包路径 → 科大云盘直链
#   static/<渠道>/latest-*.json          Windows 更新清单（最后生效）
#   static/<渠道>/latest-*.json.sig      清单的 Ed25519 签名（与清单一起、紧挨着生效）
#   static/<渠道>/appcast.xml            Mac（Sparkle）更新清单（最后生效）
#   static/<渠道>/<版本>/*.sha256        校验文件
#   static/desktop/stable/…             新底座（0.2.201 起）的更新源，公开地址 /tokenworks/desktop/：Windows 清单与 .sig、
#                                       mac-arm64/stable-mac.yml、linux-x64/stable-linux.yml（与清单一样最后生效），安装包同样经跳转表
#   static/desktop-tw/…                 0.2.206 起的客户端读的新域名签名清单，由 tokenworks.ustc.edu.cn 那台的 sync-desktop-tw.sh 使用；
#                                       这里照样同步过来（不影响 /tokenworks/desktop/），不另作处理
#   content/bundles/content-*.json       签名配置内容包 → ~/nginx/static/tokenworks-content/bundles/
#   content/<渠道>/latest.json           签名配置清单（最后生效）
#   content/v2/{bundles,<渠道>}/         0.2.104 起的配置源（issuer /oidc），同样布局 → tokenworks-content/v2/；
#                                       上面的旧源保留给 0.2.103 及更早版本
#
# 顺序：先放校验文件 → 换跳转表并 nginx -t、reload（失败恢复旧表）→ 最后换更新清单。
# 只增不删：已发布的版本目录保留，旧客户端可能仍在下载。
# 只接受「路径 → 云盘直链」格式的跳转行；其他 nginx 配置不经此脚本修改。
set -euo pipefail

work=${UPDATES_REPO:-$HOME/nginx/tokenworks-updates}   # 用只读 SSH 部署密钥克隆的工作副本
static=${UPDATES_STATIC:-$HOME/nginx/static/tokenworks-updates}
content=${CONTENT_STATIC:-$HOME/nginx/static/tokenworks-content}
map=${UPDATES_MAP:-$HOME/nginx/conf.d/tokenworks-updates-map.conf}
state=$static/.deployed
# 跳转表校验器装在服务器上（部署手册「服务器端校验器」一节），不从待部署的仓库里取：同一提交不能顺手关掉「不改已发布地址」的检查。
validator=${UPDATE_MAP_VALIDATOR:-$HOME/nginx/bin/validate-update-map.py}
[[ -f $validator && ! -L $validator ]] || { echo "缺少服务器端校验器 $validator，未同步（安装方法见 docs/ops/UPDATES-SERVER.md）" >&2; exit 1; }
case "$(realpath "$validator")" in
  "$(realpath "$work")"/*) echo "校验器不能放在更新仓库工作副本里：$validator" >&2; exit 1 ;;
esac

# 锁文件放在同步用户自己的目录里：/tmp 下的固定文件名别的本机用户可以预先占住或换成符号链接。
lock=${UPDATES_LOCK:-$(dirname "$work")/.tokenworks-updates-sync.lock}
[[ ! -L $lock ]] || { echo "锁文件是符号链接，未同步：$lock" >&2; exit 1; }
exec 9>"$lock"
flock -n 9 || exit 0

git -C "$work" fetch -q origin main
rev=$(git -C "$work" rev-parse origin/main)
[[ -f $state && $(<"$state") == "$rev" ]] && exit 0
git -C "$work" checkout -q --force --detach "$rev"
echo "$(date "+%F %T") syncing $rev"

source_map=$work/nginx/tokenworks-updates-map.conf
# Reject removal or retargeting of published artifacts before changing files.
# 下面的行格式与服务器端校验器（deploy/validate-update-map.py）一致，改一处要同时改另一处。
python3 -I "$validator" "$source_map" "$map"
bad=$(grep -n -v -E \
  -e '^[[:space:]]*(#.*)?$' \
  -e '^map \$uri \$tokenworks_update_redirect \{$' \
  -e '^[[:space:]]+default "";$' \
  -e '^[[:space:]]+/claude/tokenworks-updates/(desktop/nightly|mobile|runtime/(development|stable)|(desktop/)?(development|stable))/[0-9A-Za-z.-]+/[0-9A-Za-z._-]+ https://pan\.ustc\.edu\.cn/seafile/seafhttp/f/[0-9a-f]+/;$' \
  -e '^\}$' "$source_map" || true)
[[ -z $bad ]] || { echo "跳转表含不允许的行，未同步：" >&2; echo "$bad" >&2; exit 1; }
while IFS= read -r -d '' f; do
  python3 -m json.tool "$f" >/dev/null || { echo "JSON 无效：$f" >&2; exit 1; }
done < <(find "$work/static" -name '*.json' -print0)
while IFS= read -r -d '' f; do
  python3 -c 'import sys,xml.etree.ElementTree as e; e.parse(sys.argv[1])' "$f" || { echo "XML 无效：$f" >&2; exit 1; }
done < <(find "$work/static" -name '*.xml' -print0)
while IFS= read -r -d '' f; do
  grep -qxE '[A-Za-z0-9+/]{86}==' "$f" || { echo "签名格式无效：$f" >&2; exit 1; }
  [[ -f ${f%.sig} ]] || { echo "签名没有对应的清单：$f" >&2; exit 1; }
done < <(find "$work/static" -name 'latest-*.json.sig' -print0)

# 签名配置：清单的渠道与目录一致，指向的内容包在仓库中且大小、SHA-256 相符（签名由客户端验证）。
if [[ -d $work/content ]]; then
  python3 - "$work/content" <<'PY' || { echo "签名配置校验失败，未同步" >&2; exit 1; }
import base64, hashlib, json, os, re, sys
for feed in ('', 'v2'):
  root = os.path.join(sys.argv[1], feed)
  base = 'https://id.ustc.edu.cn/doc/claude/tokenworks-content/' + (feed + '/' if feed else '') + 'bundles/'
  for name in os.listdir(os.path.join(root, 'bundles')) if os.path.isdir(os.path.join(root, 'bundles')) else []:
    m = re.fullmatch(r'content-[0-9]+-([0-9a-f]{64})\.json', name)
    data = open(os.path.join(root, 'bundles', name), 'rb').read()
    if not m or hashlib.sha256(data).hexdigest() != m.group(1): sys.exit(f'内容包名称或校验值不符：{feed}/{name}')
  for channel in ('development', 'stable'):
    path = os.path.join(root, channel, 'latest.json')
    if not os.path.exists(path): continue
    payload = json.loads(base64.urlsafe_b64decode(json.load(open(path))['payload'] + '=='))
    bundle = payload['bundle']
    name = bundle['url'].rsplit('/', 1)[-1]
    local = os.path.join(root, 'bundles', name)
    if payload['channel'] != channel: sys.exit(f'{path}: 渠道为 {payload["channel"]}')
    # 每个源的清单只能指向本源的内容包：旧客户端只认旧地址，0.2.104 起只认 v2。
    if not bundle['url'].startswith(base) or '/' in bundle['url'][len(base):]: sys.exit(f'{path}: 内容包地址不在本源')
    if not os.path.exists(local): sys.exit(f'{path}: 缺少内容包 {name}')
    data = open(local, 'rb').read()
    if len(data) != bundle['bytes'] or hashlib.sha256(data).hexdigest() != bundle['sha256']: sys.exit(f'{path}: 内容包大小或校验值不符')
PY
fi

# 1. 除更新清单以外的文件（只增不删）
(cd "$work/static" && find . -type f ! -name 'latest-*.json' ! -name 'latest-*.json.sig' ! -name 'appcast.xml' ! -name 'stable-*.yml' ! -name 'nightly-*.yml' -print0) | while IFS= read -r -d '' f; do
  mkdir -p "$(dirname "$static/$f")" && cp "$work/static/$f" "$static/$f"
done

# 2. 跳转表：nginx -t 与 reload 均通过才保留，否则恢复旧表
if ! cmp -s "$source_map" "$map"; then
  [[ -f $map ]] && cp "$map" "$map.previous"
  cp "$source_map" "$map"
  restore_map() {
    if [[ -f $map.previous ]]; then mv "$map.previous" "$map"; else rm -f "$map"; fi
  }
  if ! docker exec nginx nginx -t -q; then
    restore_map
    echo "nginx -t 失败，已恢复旧跳转表" >&2
    exit 1
  fi
  if ! docker exec nginx nginx -s reload; then
    restore_map
    echo "nginx -s reload 失败，已恢复旧跳转表" >&2
    exit 1
  fi
  echo "reloaded nginx"
fi

# 签名配置内容包（只增不删）
for feed in . v2; do
  [[ -d $work/content/$feed/bundles ]] || continue
  mkdir -p "$content/$feed/bundles"
  for f in "$work"/content/$feed/bundles/*.json; do [[ -e $f ]] && cp "$f" "$content/$feed/bundles/"; done
done

# 3. 最后换更新清单与签名配置清单
# Windows 清单的签名紧挨着清单替换：两次 mv 之间的瞬间验签失败，客户端下次检查即恢复。
(cd "$work/static" && find . -type f \( -name 'latest-*.json' -o -name 'appcast.xml' -o -name 'stable-*.yml' -o -path './desktop/nightly/mac-arm64/nightly-mac.yml' \) -print0) | while IFS= read -r -d '' f; do
  mkdir -p "$(dirname "$static/$f")"
  for g in "$f.sig" "$f"; do
    [[ -f $work/static/$g ]] || continue
    cp "$work/static/$g" "$static/$g.tmp" && mv "$static/$g.tmp" "$static/$g"
  done
done

for feed in . v2; do
  for channel in development stable; do
    f=$work/content/$feed/$channel/latest.json
    [[ -f $f ]] || continue
    d=$content/$feed/$channel
    mkdir -p "$d" && cp "$f" "$d/latest.json.tmp" && mv "$d/latest.json.tmp" "$d/latest.json"
  done
done

mkdir -p "$static" && echo "$rev" > "$state"
echo "$(date "+%F %T") deployed $rev"
