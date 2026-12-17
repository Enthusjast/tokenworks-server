#!/usr/bin/env bash
# 在 tokenworks.ustc.edu.cn 的主机（ssh 别名 tw，root，/root/nginx）上定时运行：从 tokenworks-updates 仓库同步
# 新底座桌面更新源（公开地址 https://tokenworks.ustc.edu.cn/desktop/，0.2.206 起的客户端读这里），有变化才 reload。
# id.ustc.edu.cn 那台照旧用 deploy/sync-updates.sh；两边读同一个仓库、同一张跳转表。见 docs/ops/UPDATES-SERVER.md「2026-11-30」。
#
#   crontab -e
#   * * * * * $HOME/nginx/bin/sync-desktop-tw.sh >> $HOME/nginx/logs/tokenworks-desktop-sync.log 2>&1
#
# 取仓库里的：
#   nginx/tokenworks-updates-map.conf   安装包路径 → 科大云盘直链（与 id 同一张表，键是内部路径 /claude/tokenworks-updates/…）
#   static/runtime/<渠道>/…             无头 Runtime 的更新源（tools/release/runtime-update-source.mjs），公开地址
#                                       https://tokenworks.ustc.edu.cn/runtime/，放到 static/tokenworks-runtime/
#   static/desktop/<渠道>/…             两边共用的文件：.sha256、mac-arm64/、linux-x64/ 下的 yml。这里的签名清单是 id 前缀的，不放到这台机器上
#   static/desktop-tw/<渠道>/latest-*.json(.sig)  新域名前缀的签名清单（tools/release/desktop-update-source.mjs 与 id 那份同时写）
# 放到 static/tokenworks-desktop/<渠道>/（容器内 /usr/share/nginx/html/tokenworks-desktop/），nginx 把 /desktop/ 内部改写过去。
#
# 顺序与 sync-updates.sh 相同：先放校验文件 → 换跳转表并 nginx -t、reload（失败恢复旧表）→ 最后换 yml 和签名清单。
# 只增不删：已发布的版本目录保留。只接受「路径 → 云盘直链」格式的跳转行。
set -euo pipefail

base=${NGINX_HOME:-$HOME/nginx}
work=${UPDATES_REPO:-$base/tokenworks-updates}      # 用只读 SSH 部署密钥克隆的工作副本
static=${DESKTOP_STATIC:-$base/static/tokenworks-desktop}
map=${UPDATES_MAP:-$base/conf.d/tokenworks-updates-map.conf}
state=${DESKTOP_STATE:-$base/.tokenworks-desktop-deployed}   # 不放在对外目录里
public_base=https://tokenworks.ustc.edu.cn/desktop
runtime_base=https://tokenworks.ustc.edu.cn/runtime
# 跳转表校验器装在服务器上，不从待部署的仓库里取：同一提交不能顺手关掉「不改已发布地址」的检查。
validator=${UPDATE_MAP_VALIDATOR:-$base/bin/validate-update-map.py}
[[ -f $validator && ! -L $validator ]] || { echo "缺少服务器端校验器 $validator，未同步（安装方法见 docs/ops/UPDATES-SERVER.md）" >&2; exit 1; }
case "$(realpath "$validator")" in
  "$(realpath "$work")"/*) echo "校验器不能放在更新仓库工作副本里：$validator" >&2; exit 1 ;;
esac

lock=${UPDATES_LOCK:-$base/.tokenworks-desktop-sync.lock}
[[ ! -L $lock ]] || { echo "锁文件是符号链接，未同步：$lock" >&2; exit 1; }
exec 9>"$lock"
flock -n 9 || exit 0

git -C "$work" fetch -q origin main
rev=$(git -C "$work" rev-parse origin/main)
[[ -f $state && $(<"$state") == "$rev" ]] && exit 0
git -C "$work" checkout -q --force --detach "$rev"
echo "$(date "+%F %T") syncing $rev"

source_map=$work/nginx/tokenworks-updates-map.conf
shared=$work/static/desktop
signed=$work/static/desktop-tw
[[ -d $shared ]] || { echo "仓库里没有 static/desktop/，未同步" >&2; exit 1; }

# 跳转表：先过服务器端校验器，再逐行检查格式（与 deploy/sync-updates.sh、validate-update-map.py 一致，改一处要同时改另一处）。
python3 -I "$validator" "$source_map" "$map"
bad=$(grep -n -v -E \
  -e '^[[:space:]]*(#.*)?$' \
  -e '^map \$uri \$tokenworks_update_redirect \{$' \
  -e '^[[:space:]]+default "";$' \
  -e '^[[:space:]]+/claude/tokenworks-updates/(desktop/nightly|mobile|runtime/(development|stable)|(desktop/)?(development|stable))/[0-9A-Za-z.-]+/[0-9A-Za-z._-]+ https://pan\.ustc\.edu\.cn/seafile/seafhttp/f/[0-9a-f]+/;$' \
  -e '^\}$' "$source_map" || true)
[[ -z $bad ]] || { echo "跳转表含不允许的行，未同步：" >&2; echo "$bad" >&2; exit 1; }

# 文件名只允许常见字符；新域名目录里只能有签名清单，地址都在本域名本渠道下，且 id 那边有同名清单（两边同时发布）。
python3 -I - "$shared" "$signed" "$public_base" <<'PY' || { echo "更新源校验失败，未同步" >&2; exit 1; }
import json, os, re, sys, xml.etree.ElementTree as ET
shared, signed, public_base = sys.argv[1:]
safe = re.compile(r'[0-9A-Za-z._-]+')
for root, dirs, files in os.walk(shared):
  for name in dirs + files:
    if not safe.fullmatch(name): sys.exit(f'不允许的文件名：{os.path.join(root, name)}')
  for name in files:
    path = os.path.join(root, name)
    if os.path.islink(path): sys.exit(f'不允许符号链接：{path}')
    if name.endswith('.json'): json.load(open(path))
    if name.endswith('.xml'): ET.parse(path)
    if name.endswith('.sha256') and not re.fullmatch(r'[0-9a-f]{64}  ' + re.escape(name[:-7]) + r'\n?', open(path).read()): sys.exit(f'校验文件格式不对：{path}')
if os.path.isdir(signed):
  for channel in os.listdir(signed):
    folder = os.path.join(signed, channel)
    if channel not in ('stable', 'nightly') or not os.path.isdir(folder) or os.path.islink(folder): sys.exit(f'desktop-tw 下不允许：{channel}')
    for name in os.listdir(folder):
      path = os.path.join(folder, name)
      if os.path.islink(path) or not os.path.isfile(path): sys.exit(f'不允许：{path}')
      if name.endswith('.json.sig'):
        if not re.fullmatch(r'[A-Za-z0-9+/]{86}==\n?', open(path).read()): sys.exit(f'签名格式无效：{path}')
        if not os.path.isfile(path[:-4]): sys.exit(f'签名没有对应的清单：{path}')
        continue
      if not re.fullmatch(r'latest-(windows-amd64|linux-x64|darwin-arm64)\.json', name): sys.exit(f'desktop-tw 下只能放签名清单：{path}')
      if not os.path.isfile(path + '.sig'): sys.exit(f'清单没有签名：{path}')
      if not os.path.isfile(os.path.join(shared, channel, name)): sys.exit(f'id 那边没有同名清单（两边要同时发布）：{channel}/{name}')
      manifest = json.load(open(path))
      prefix = f'{public_base}/{channel}/'
      if manifest.get('channel') != channel: sys.exit(f'{path}: 渠道为 {manifest.get("channel")}')
      for artifact in manifest.get('artifacts') or [None]:
        url = (artifact or {}).get('url', '')
        if not url.startswith(prefix) or artifact.get('sha256Url') != url + '.sha256': sys.exit(f'{path}: 安装包地址不在 {prefix} 下')
PY

# 1. 两边共用、除 yml 和签名清单以外的文件（只增不删）
(cd "$shared" && find . -type f ! -name 'latest-*.json' ! -name 'latest-*.json.sig' ! -name 'stable-*.yml' ! -name 'nightly-*.yml' -print0) | while IFS= read -r -d '' f; do
  mkdir -p "$(dirname "$static/$f")" && cp "$shared/$f" "$static/$f"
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

# 3. 最后换 yml 与新域名的签名清单；签名紧挨着清单替换
(cd "$shared" && find . -type f \( -name 'stable-*.yml' -o -name 'nightly-*.yml' \) -print0) | while IFS= read -r -d '' f; do
  mkdir -p "$(dirname "$static/$f")"
  cp "$shared/$f" "$static/$f.tmp" && mv "$static/$f.tmp" "$static/$f"
done
if [[ -d $signed ]]; then
  (cd "$signed" && find . -type f -name 'latest-*.json' -print0) | while IFS= read -r -d '' f; do
    mkdir -p "$(dirname "$static/$f")"
    for g in "$f.sig" "$f"; do
      cp "$signed/$g" "$static/$g.tmp" && mv "$static/$g.tmp" "$static/$g"
    done
  done
fi

# 4. 无头 Runtime 的更新源：先放校验文件，最后换签名清单（签名紧挨着清单替换）。只增不删。
runtime=$work/static/runtime
runtime_static=${RUNTIME_STATIC:-$base/static/tokenworks-runtime}
if [[ -d $runtime ]]; then
  python3 -I - "$runtime" "$runtime_base" <<'PY' || { echo "Runtime 更新源校验失败，未同步" >&2; exit 1; }
import json, os, re, sys
runtime, public_base = sys.argv[1:]
safe = re.compile(r'[0-9A-Za-z._-]+')
for root, dirs, files in os.walk(runtime):
  for name in dirs + files:
    if not safe.fullmatch(name): sys.exit(f'不允许的文件名：{os.path.join(root, name)}')
  for name in files:
    path = os.path.join(root, name)
    if os.path.islink(path): sys.exit(f'不允许符号链接：{path}')
    if name.endswith('.json'): json.load(open(path))
    if name.endswith('.sha256') and not re.fullmatch(r'[0-9a-f]{64}  ' + re.escape(name[:-7]) + r'\n?', open(path).read()): sys.exit(f'校验文件格式不对：{path}')
    if name.endswith('.json.sig'):
      if not re.fullmatch(r'[A-Za-z0-9+/]{86}==\n?', open(path).read()): sys.exit(f'签名格式无效：{path}')
      if not os.path.isfile(path[:-4]): sys.exit(f'签名没有对应的清单：{path}')
for channel in sorted(os.listdir(runtime)):
  folder = os.path.join(runtime, channel)
  if not os.path.isdir(folder): continue
  if channel not in ('stable', 'development'): sys.exit(f'runtime 下不允许的渠道：{channel}')
  for name in sorted(os.listdir(folder)):
    if not re.fullmatch(r'latest-runtime-linux-x64\.json', name): continue
    manifest = json.load(open(os.path.join(folder, name)))
    prefix = f'{public_base}/{channel}/'
    if manifest.get('channel') != channel or manifest.get('target') != 'runtime-linux-x64': sys.exit(f'{channel}/{name}: 渠道或目标不对')
    for artifact in manifest.get('artifacts') or [None]:
      url = (artifact or {}).get('url', '')
      if not url.startswith(prefix) or artifact.get('sha256Url') != url + '.sha256': sys.exit(f'{channel}/{name}: 安装包地址不在 {prefix} 下')
PY
  (cd "$runtime" && find . -type f ! -name 'latest-*.json' ! -name 'latest-*.json.sig' -print0) | while IFS= read -r -d '' f; do
    mkdir -p "$(dirname "$runtime_static/$f")" && cp "$runtime/$f" "$runtime_static/$f"
  done
  (cd "$runtime" && find . -type f -name 'latest-*.json' -print0) | while IFS= read -r -d '' f; do
    mkdir -p "$(dirname "$runtime_static/$f")"
    for g in "$f.sig" "$f"; do
      cp "$runtime/$g" "$runtime_static/$g.tmp" && mv "$runtime_static/$g.tmp" "$runtime_static/$g"
    done
  done
fi

echo "$rev" > "$state"
echo "$(date "+%F %T") deployed $rev"
