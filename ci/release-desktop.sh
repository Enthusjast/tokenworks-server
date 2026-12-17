#!/usr/bin/env bash
# 新底座（0.2.201 起）发版收尾，在负责人的 Mac 上运行：核对云盘上的签名包 → 建发布页 → 写新底座更新源 → 生成迁移清单草稿。
# 更新源两个地址同时写（docs/ops/UPDATES-SERVER.md「2026-11-30」）：https://id.ustc.edu.cn/tokenworks/desktop 给 0.2.205 及更早的
# 客户端（tokenworks-updates 的 static/desktop/），https://tokenworks.ustc.edu.cn/desktop 给 0.2.206 起的客户端（签名清单在
# static/desktop-tw/，其余文件共用 static/desktop/）。两台服务器各自每分钟从更新仓库同步。
#
#   ci/release-desktop.sh <版本>                 例如 ci/release-desktop.sh 0.2.201
#   UPDATES_ONLY=1 ci/release-desktop.sh <版本>  发布页已建好，只重写更新源
#   MAC_LOCAL_DIR=<目录>                          Mac 包在本机出（bash ci/build-desktop-release.sh <输出目录>）时，给出其 publish 目录；
#                                                先用 pwsh ci/upload-release.ps1 -Output <输出目录> 传到云盘
#   SWITCH_DOWNLOADS=1                            同时把固定下载入口切到本版（迁移第 7 步，见 docs/ops/MIGRATION-201.md）
#
# 前提：
#   - 受保护标签 v<版本> 已推送，release:desktop:* 作业已把签名包传到云盘 TokenWorks/<版本>/，GitLab 留有校验值与 yml；
#   - 发布说明 docs/releases/<版本>.md 已提交；网盘已授权（node tools/release/pan-link.mjs login），发布令牌在钥匙串；
#   - tokenworks-updates 已克隆（默认与本仓库同级或上一级，UPDATES_REPO 可指定），检出干净的 main。
#
# 云盘可被 Runner 凭据改写：每个文件都从云盘整个读一遍重算 SHA-256，必须与该标签 CI 作业留下的校验值（只读令牌取回）一致，
# 云盘上的 .sha256 也要一致；本机出的 Mac 包则与 MAC_LOCAL_DIR 里的文件一致。核对不了的平台整个跳过，不上发布页也不写更新源。
# 只比 .sha256 不够：调包安装包而不动 .sha256 也能通过，应用内更新会被客户端拦下，但发布页和固定下载入口发出去的就是被换过的文件。
# 构建记录取自「该标签、该提交」的流水线里成功的作业（按作业编号取产物），不按名字取：同名分支上的流水线也能留下同名作业。
#   CI_RECORD_BY_REF=1  新的取法失败（接口变化等）时由负责人临时改回按标签名取，用前先确认仓库里没有与标签同名的分支。
# 迁移清单只生成 spec，由负责人决定何时用 tools/migration/migration-manifest.mjs 签成 remind / required。
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?用法：release-desktop.sh <版本>}
tag=v$version
notes=docs/releases/$version.md
remote=ustcpan:TokenWorks/$version

[[ $version =~ ^0\.(2\.2[0-9][0-9]|3\.[1-9][0-9]*)$ ]] || { echo "$version 不是新底座正式版（0.2.2xx 或 0.3.x）" >&2; exit 1; }
[[ $(node -p "require('./desktop.lock.json').productVersion") == "$version" ]] || { echo "desktop.lock.json 的 productVersion 不是 $version" >&2; exit 1; }
[[ -f $notes ]] || { echo "缺少发布说明 $notes" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git fetch -q origin tag "$tag" || { echo "标签 $tag 不存在" >&2; exit 1; }

updates=${UPDATES_REPO:-}
for candidate in ../tokenworks-updates ../../tokenworks-updates ../../../tokenworks-updates; do
  [[ -z $updates && -d $candidate/.git ]] && updates=$(cd "$candidate" && pwd)
done
[[ -n $updates ]] || { echo '找不到 tokenworks-updates 仓库（用 UPDATES_REPO 指定）' >&2; exit 1; }
[[ $(git -C "$updates" branch --show-current) == main ]] || { echo "$updates 必须检出 main" >&2; exit 1; }
[[ -z $(git -C "$updates" status --porcelain) ]] || { echo "$updates 有未提交的改动" >&2; exit 1; }
git -C "$updates" pull -q --ff-only origin main

api=https://git.ustc.edu.cn/api/v4/projects/wangfeng%2Ftokenworks
tag_commit=$(git rev-parse "refs/tags/$tag^{commit}")
ci_get() {   # <接口路径与参数>：带只读令牌请求，令牌只经标准输入传给 curl；失败时输出为空
  security find-generic-password -a tokenworks -s git.ustc.edu.cn-ci-read -w | sed 's/^/PRIVATE-TOKEN: /' \
    | curl -fsS -g -H @- "$api/$1" 2>/dev/null || true
}
ci_job() {   # <作业名>：标签流水线（ref 是该标签、提交是标签指向的提交）里成功的那个作业的编号，重试过取最新的；找不到时输出为空
  local cached=$feed_dir/jobs/$1 pipeline id
  if [[ ! -f $cached ]]; then
    mkdir -p "$feed_dir/jobs"
    id=
    for pipeline in $(ci_get "pipelines?ref=$tag&sha=$tag_commit&scope=tags&per_page=20" \
        | python3 -I -c 'import json,sys
try: rows = json.load(sys.stdin)
except Exception: rows = []
print(" ".join(str(r["id"]) for r in rows if isinstance(r, dict) and r.get("ref") == sys.argv[1] and r.get("sha") == sys.argv[2] and isinstance(r.get("id"), int)))' "$tag" "$tag_commit"); do
      id=$(ci_get "pipelines/$pipeline/jobs?scope[]=success&per_page=100" | python3 -I -c 'import json,sys
try: rows = json.load(sys.stdin)
except Exception: rows = []
ids = [r["id"] for r in rows if isinstance(r, dict) and r.get("name") == sys.argv[1] and r.get("status") == "success" and r.get("ref") == sys.argv[2] and isinstance(r.get("id"), int)]
print(max(ids) if ids else "")' "$1" "$tag")
      [[ -n $id ]] && break
    done
    printf '%s\n' "$id" > "$cached"
  fi
  cat "$cached"
}
ci_file() {   # <作业> <publish 下的文件名>：该标签 CI 作业留下的小文件；取不到时输出为空
  if [[ ${CI_RECORD_BY_REF:-} == 1 ]]; then
    ci_get "jobs/artifacts/$tag/raw/.local/release-output/publish/$2?job=$1"
    return 0
  fi
  local job
  job=$(ci_job "$1")
  [[ $job =~ ^[0-9]+$ ]] || return 0
  ci_get "jobs/$job/artifacts/.local/release-output/publish/$2"
}
cloud_sha() { rclone cat "$remote/$1.sha256" 2>/dev/null | cut -d' ' -f1; }
# 云盘上文件本身的 SHA-256：整个读一遍（几百 MB，每个文件一两分钟）。读取失败时得到的不是完整文件的校验值，同样对不上。
cloud_file_sha() { rclone cat "$remote/$1" | shasum -a 256 | cut -d' ' -f1; }
# verify() 核对过的校验值记在这里，后面写更新源、迁移清单只用它，不再从云盘重读 .sha256（重读期间可被调包）。
verified_sha() { local value; value=$(cat "$feed_dir/verified/$1" 2>/dev/null) && [[ $value =~ ^[0-9a-f]{64}$ ]] || { echo "$1 没有核对过的校验值" >&2; exit 1; }; printf '%s\n' "$value"; }
cloud_bytes() { rclone size --json "$remote/$1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["bytes"])'; }

all=$(rclone lsf "$remote/" 2>/dev/null || true)
[[ -n $all ]] || { echo "云盘 TokenWorks/$version/ 是空的" >&2; exit 1; }
has() { grep -qxF "$1" <<<"$all"; }
exe=TokenWorks-$version-win-x64.exe
dmg=TokenWorks-$version-mac-arm64.dmg
zip=TokenWorks-$version-mac-arm64.zip
appimage=TokenWorks-$version-linux-x86_64.AppImage
feed_dir=$(mktemp -d)
trap 'rm -rf "$feed_dir"' EXIT
mkdir -p "$feed_dir/verified"

# 逐平台核对；通过的平台才进入发布页和更新源。
platforms=()
verify() {   # <平台> <作业> <yml 或空> <要核对的文件>...
  local platform=$1 job=$2 yml=$3 name expected
  shift 3
  local staged=$feed_dir/staged-$platform
  rm -rf "$staged" && mkdir -p "$staged"
  for name in "$@"; do
    has "$name" && has "$name.sha256" || { echo "跳过 $platform：云盘缺少 $name 或其 .sha256" >&2; return 0; }
    if [[ $platform == Mac && -n ${MAC_LOCAL_DIR:-} ]]; then
      [[ -f $MAC_LOCAL_DIR/$name ]] || { echo "跳过 Mac：$MAC_LOCAL_DIR 里没有 $name" >&2; return 0; }
      expected=$(shasum -a 256 "$MAC_LOCAL_DIR/$name" | cut -d' ' -f1)
    else
      expected=$(ci_file "$job" "$name.sha256" | cut -d' ' -f1)
    fi
    [[ -n $expected ]] || { echo "跳过 $platform：取不到 $name 的构建记录（多半是只读令牌 git.ustc.edu.cn-ci-read 过期，或标签 $tag 的流水线里没有成功的 $job 作业）" >&2; return 0; }
    [[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo "$name 的构建记录不是 SHA-256，已中止" >&2; exit 1; }
    [[ $(cloud_sha "$name") == "$expected" ]] || { echo "$name 在云盘上的校验值与构建记录不一致，已中止" >&2; exit 1; }
    echo "核对云盘上的 $name …" >&2
    [[ $(cloud_file_sha "$name") == "$expected" ]] || { echo "$name 在云盘上的内容与构建记录不一致（.sha256 没变，文件本身被换过或读取失败），已中止" >&2; exit 1; }
    printf '%s\n' "$expected" > "$staged/$name"
  done
  if [[ -n $yml ]]; then
    mkdir -p "$feed_dir/$platform"
    if [[ $platform == Mac && -n ${MAC_LOCAL_DIR:-} ]]; then cp "$MAC_LOCAL_DIR/$yml" "$feed_dir/$platform/$yml"
    else ci_file "$job" "$yml" > "$feed_dir/$platform/$yml"; fi
    [[ -s $feed_dir/$platform/$yml ]] || { echo "跳过 $platform：取不到 $yml" >&2; return 0; }
  fi
  cp "$staged"/* "$feed_dir/verified/"
  platforms+=("$platform")
}
verify Windows release:desktop:windows '' "$exe"
verify Mac release:desktop:macos-arm64 stable-mac.yml "$dmg" "$zip"
verify Linux release:desktop:linux stable-linux.yml "$appimage"
[[ ${#platforms[@]} -gt 0 ]] || { echo '没有可发布的平台' >&2; exit 1; }
echo "核对通过：${platforms[*]}"
included() { [[ " ${platforms[*]} " == *" $1 "* ]]; }

links_for() {   # 文件名... → 每行「文件名=直链」，数量不符即中止
  local output count
  output=$(node tools/release/pan-link.mjs link "$version" "$@") || { echo '获取云盘下载链接失败' >&2; exit 1; }
  count=$(grep -c . <<<"$output")
  [[ $count -eq $# ]] || { echo "下载链接数量（$count）与文件数量（$#）不符" >&2; exit 1; }
  printf '%s\n' "$output"
}
link_of() { links_for "$1" | cut -d= -f2-; }

installers=()
included Windows && installers+=("$exe" "$exe.sha256")
included Mac && installers+=("$dmg" "$dmg.sha256")
included Linux && installers+=("$appimage" "$appimage.sha256")
if [[ ${UPDATES_ONLY:-} == 1 ]]; then
  echo 'UPDATES_ONLY=1：发布页已存在，只重写更新源'
else
  printf '发布页附件：\n'; printf '  %s\n' "${installers[@]}"
  read -r -p "创建发布 ${tag}？[y/N] " answer
  [[ $answer == [yY] ]] || exit 1
  release_links_output=$(links_for "${installers[@]}")
  release_links=()
  while IFS= read -r line; do [[ -n $line ]] && release_links+=("$line"); done <<<"$release_links_output"
  ci/create-release.sh "$tag" "$notes" "${release_links[@]}"
fi

# 同步脚本与跳转表校验器以本仓库 deploy/ 为准；有变化时随本次提交带进更新源，服务器上要按部署手册 §7.2 重装。
# sync-desktop-tw.sh 与校验器装在 tokenworks.ustc.edu.cn 那台（/root/nginx/bin/），sync-updates.sh 与校验器装在 id 那台。
for script in deploy/sync-updates.sh deploy/sync-desktop-tw.sh deploy/validate-update-map.py; do
  if ! cmp -s "$script" "$updates/$script"; then mkdir -p "$updates/deploy" && cp "$script" "$updates/$script"; echo "!!! 已更新 $updates/$script：推送后在对应服务器上按 docs/ops/UPDATES-SERVER.md 重装（校验器装到 ~/nginx/bin/，同步脚本不从仓库读它）" >&2; fi
done

key() { security find-generic-password -a tokenworks -s tokenworks-sparkle-key -w; }
if included Windows; then
  bytes=$(cloud_bytes "$exe")
  exe_sha=$(verified_sha "$exe")
  # 差异下载（0.2.204 起的客户端）：SHA-512 取自该标签 CI 作业的记录，blockmap 在云盘上与安装包同目录；缺一项就只发整包。
  windows_extra=()
  sha512=$(ci_file release:desktop:windows "$exe.sha512" | tr -d '[:space:]')
  if [[ -n $sha512 ]] && has "$exe.blockmap"; then
    windows_extra=("sha512=$sha512" "$exe.blockmap=$(link_of "$exe.blockmap")")
  else
    echo "Windows 不提供差异下载：缺少 CI 记录的 $exe.sha512 或云盘上的 $exe.blockmap" >&2
  fi
  key | node tools/release/desktop-update-source.mjs windows "$updates" "$version" - "$exe" "$bytes" "$exe_sha  $exe" "$(link_of "$exe")" ${windows_extra[@]+"${windows_extra[@]}"}
fi
if included Mac; then
  mac_files=("$zip")
  has "$zip.blockmap" && mac_files+=("$zip.blockmap")
  mac_links_output=$(links_for "${mac_files[@]}")
  mac_links=()
  while IFS= read -r line; do [[ -n $line ]] && mac_links+=("$line"); done <<<"$mac_links_output"
  # 0.2.206 起的 macOS 客户端只读签名清单（审计 U1）；不签名的 stable-mac.yml 继续发布，给 0.2.205 及更早的客户端。
  # SHA-512 取自同一次构建的 yml：MacUpdater 用它核对下载和缓存的 zip。
  zip_sha512=$(awk '/^sha512: /{print $2; exit}' "$feed_dir/Mac/stable-mac.yml")
  [[ -n $zip_sha512 ]] || { echo "stable-mac.yml 里没有 sha512" >&2; exit 1; }
  mac_extra=("sha512=$zip_sha512")
  for line in "${mac_links[@]}"; do [[ $line == "$zip.blockmap="* ]] && mac_extra+=("$line"); done
  key | node tools/release/desktop-update-source.mjs mac "$updates" "$version" - "$zip" "$(cloud_bytes "$zip")" "$(verified_sha "$zip")  $zip" "$(grep "^$zip=" <<<"$mac_links_output" | cut -d= -f2-)" "${mac_extra[@]}"
  node tools/release/desktop-update-source.mjs feed "$updates" "$version" mac-arm64 "$feed_dir/Mac/stable-mac.yml" "${mac_links[@]}"
fi
if included Linux; then
  # Signed manifest for clients that verify Linux updates (from this release on);
  # the unsigned yml stays only so older Linux installs can reach this version.
  appimage_feed_sha=$(verified_sha "$appimage"); appimage_feed_bytes=$(cloud_bytes "$appimage")
  # electron-updater 核对已下载的 AppImage 只看 sha512，取同一次构建的 yml 里那一项一起签进清单（见 desktop-update-source.mjs）。
  appimage_sha512=$(awk '/^sha512: /{print $2; exit}' "$feed_dir/Linux/stable-linux.yml")
  [[ -n $appimage_sha512 ]] || { echo "stable-linux.yml 里没有 sha512" >&2; exit 1; }
  key | node tools/release/desktop-update-source.mjs linux "$updates" "$version" - "$appimage" "$appimage_feed_bytes" "$appimage_feed_sha  $appimage" "$(link_of "$appimage")" "sha512=$appimage_sha512"
  node tools/release/desktop-update-source.mjs feed "$updates" "$version" linux-x64 "$feed_dir/Linux/stable-linux.yml" "$appimage=$(link_of "$appimage")"
fi

if [[ ${SWITCH_DOWNLOADS:-} == 1 ]]; then
  download_files=()
  included Windows && download_files+=("$exe")
  included Mac && download_files+=("$dmg")
  included Linux && download_files+=("$appimage")
  download_links_output=$(links_for "${download_files[@]}")
  download_links=()
  while IFS= read -r line; do [[ -n $line ]] && download_links+=("$line"); done <<<"$download_links_output"
  download_hashes=()
  for name in "${download_files[@]}"; do hash=$(verified_sha "$name"); download_hashes+=("$name.sha256=$hash"); done
  node tools/release/update-downloads.mjs "$updates" "$version" "${download_links[@]}" "${download_hashes[@]}"
fi

# 迁移清单草稿：Windows 在 109 里直接下载安装程序，Mac、Linux 打开下载地址。仓库外保存，由负责人决定何时签名发布。
# 每个条目都带上述核对过的 sha256 与字节数（link 条目由客户端在打开前核对，见 tokenworks-bootstrap lib/migration.js）。
spec=${MIGRATION_SPEC:-$HOME/tokenworks-releases/migration-$version.json}
mkdir -p "$(dirname "$spec")"
spec_args=()
if included Windows; then
  spec_args+=(windows "$exe" "$exe_sha" "$bytes" "$(link_of "$exe")")
fi
local_bytes() { if [[ -n ${MAC_LOCAL_DIR:-} ]]; then wc -c < "$MAC_LOCAL_DIR/$1" | tr -d ' '; else cloud_bytes "$1"; fi; }
if included Mac; then
  dmg_sha=$(verified_sha "$dmg"); dmg_bytes=$(local_bytes "$dmg"); dmg_link=$(link_of "$dmg")
  spec_args+=(macos "$dmg_sha" "$dmg_bytes" "$dmg_link")
fi
if included Linux; then
  appimage_sha=$(verified_sha "$appimage"); appimage_bytes=$(cloud_bytes "$appimage"); appimage_link=$(link_of "$appimage")
  spec_args+=(linux "$appimage_sha" "$appimage_bytes" "$appimage_link")
fi
python3 - "$spec" "$version" "${spec_args[@]}" <<'PY'
import json, sys
path, version, *rest = sys.argv[1:]
artifacts = {}
while rest:
    kind = rest.pop(0)
    if kind == 'windows':
        name, sha, size, url = rest[:4]; del rest[:4]
        artifacts['windows-x64'] = {'kind': 'installer', 'url': url, 'fileName': name, 'sha256': sha, 'bytes': int(size)}
    else:
        sha, size, url = rest[:3]; del rest[:3]
        assert len(sha) == 64 and int(size) > 0, kind
        artifacts[{'macos': 'macos-arm64', 'linux': 'linux-x64'}[kind]] = {'kind': 'link', 'url': url, 'sha256': sha, 'bytes': int(size)}
# 目标版本固定 0.2.201，不随本次版本走：201–205 也跑迁移检查，目标更高会对它们弹「需要完整安装」（tools/migration/migration-manifest.mjs 拒绝更高的值，原因见 docs/ops/MIGRATION-201.md）。
# 安装包仍是本次版本的；目标版本只决定哪些客户端会看到提示（低于 201 的旧底座）。
json.dump({'targetVersion': '0.2.201', 'validDays': 30, 'artifacts': artifacts}, open(path, 'w'), ensure_ascii=False, indent=2)
PY
echo "迁移清单草稿：$spec（发布时运行 key | node tools/migration/migration-manifest.mjs $updates stable remind $spec -，见 docs/ops/MIGRATION-201.md）"

skipped=()
for platform in Windows Mac Linux; do included "$platform" || skipped+=("$platform"); done
[[ ${#skipped[@]} -eq 0 ]] || echo "!!! 未写入：${skipped[*]}。若 $notes 写了这些平台，先补包或改说明再推送。" >&2
git -C "$updates" add -A
git -C "$updates" commit -qm "TokenWorks desktop $version"
git -C "$updates" show --stat --format='%s' HEAD
read -r -p "推送到更新源（推送后 201 起的客户端即开始收到 ${version}）？[y/N] " answer
if [[ $answer == [yY] ]]; then
  git -C "$updates" push -q origin main
  echo '已推送：1 分钟内两台 nginx 生效。核对两个地址：docs/ops/UPDATES-SERVER.md「核对（校外网络）」'
else
  echo "未推送。之后可运行：git -C $updates push origin main；放弃则：git -C $updates reset --hard origin/main"
fi
