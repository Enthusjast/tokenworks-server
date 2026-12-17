#!/usr/bin/env bash
# 无头 Runtime 发版收尾，在负责人的 Mac 上运行（docs/planning/TOKENWORKS-RUNTIME.md §13.2）：
# 核对云盘上的 tarball 与该标签 CI 作业留下的校验值 → 取云盘分享直链 → 写 tokenworks-updates 的 runtime 更新源。
#
#   ci/release-runtime.sh <版本>        例如 ci/release-runtime.sh 0.3.4
#
# 前提：
#   - 受保护标签 v<版本> 已推送，build:runtime:linux 作业已成功（产物里有 tar.zst 与 .sha256）；
#   - tarball 与 .sha256 已传到云盘 TokenWorks/<版本>/（rclone copy 到 ustcpan:TokenWorks/<版本>/）；
#   - tokenworks-updates 已克隆（默认与本仓库同级或上一级，UPDATES_REPO 可指定），检出干净的 main；
#   - Runtime 的 Ed25519 私钥在钥匙串（security find-generic-password -a tokenworks -s tokenworks-runtime-key -w），
#     公钥已填进 edition/publisher/runtime-updates.json（密钥只经标准输入传给签名脚本，不落盘）。
#
# 云盘可被 Runner 凭据改写：tarball 从云盘整个读一遍重算 SHA-256，必须与该标签 CI 作业留下的校验值一致；
# 只比 .sha256 不够（调包而不动 .sha256 也能通过）。构建记录取自「该标签、该提交」的流水线里成功的作业，按作业编号取产物。
# 测试包（<版本>-test.<日期>.<序号>）不走这个脚本：它的渠道、签名与分发由负责人另行安排。
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?用法：release-runtime.sh <版本>}
tag=v$version
notes=docs/releases/$version.md
remote=ustcpan:TokenWorks/$version
file=tokenworks-runtime-$version-linux-x64.tar.zst
job=build:runtime:linux

[[ $version =~ ^0\.3\.[1-9][0-9]*$ ]] || { echo "$version 不是 Runtime 正式版（0.3.x，不带预发布后缀）" >&2; exit 1; }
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
feed_dir=$(mktemp -d)
trap 'rm -rf "$feed_dir"' EXIT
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
  local job_id
  job_id=$(ci_job "$1")
  [[ $job_id =~ ^[0-9]+$ ]] || return 0
  ci_get "jobs/$job_id/artifacts/.local/release-output/publish/$2"
}

expected=$(ci_file "$job" "$file.sha256" | cut -d' ' -f1)
[[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo "取不到 $file 的构建记录（只读令牌 git.ustc.edu.cn-ci-read 过期，或标签 $tag 的流水线里没有成功的 $job 作业）" >&2; exit 1; }
[[ $(rclone cat "$remote/$file.sha256" 2>/dev/null | cut -d' ' -f1) == "$expected" ]] || { echo "$file 在云盘上的校验值与构建记录不一致，已中止" >&2; exit 1; }
echo "核对云盘上的 $file …" >&2
# 读取失败时得到的不是完整文件的校验值，同样对不上。
[[ $(rclone cat "$remote/$file" | shasum -a 256 | cut -d' ' -f1) == "$expected" ]] || { echo "$file 在云盘上的内容与构建记录不一致（.sha256 没变，文件本身被换过或读取失败），已中止" >&2; exit 1; }
bytes=$(rclone size --json "$remote/$file" | python3 -c 'import json,sys; print(json.load(sys.stdin)["bytes"])')
link=$(node tools/release/pan-link.mjs link "$version" "$file") || { echo '获取云盘下载链接失败' >&2; exit 1; }
[[ $link =~ ^https://pan\.ustc\.edu\.cn/seafile/seafhttp/f/[0-9a-f]+/$ ]] || { echo "下载链接不对：$link" >&2; exit 1; }

# 同步脚本与跳转表校验器以本仓库 deploy/ 为准：Runtime 的路径要两个脚本和校验器都认，有变化时随本次提交带进更新源，
# 服务器上要按 docs/ops/UPDATES-SERVER.md 重装。
for script in deploy/sync-updates.sh deploy/sync-desktop-tw.sh deploy/validate-update-map.py; do
  if ! cmp -s "$script" "$updates/$script"; then
    mkdir -p "$updates/deploy" && cp "$script" "$updates/$script"
    echo "!!! 已更新 $updates/$script：推送后在对应服务器上按 docs/ops/UPDATES-SERVER.md 重装" >&2
  fi
done

security find-generic-password -a tokenworks -s tokenworks-runtime-key -w \
  | node tools/release/runtime-update-source.mjs "$updates" "$version" - "$file" "$bytes" "$expected  $file" "$link"
git -C "$updates" add -A
git -C "$updates" commit -qm "TokenWorks runtime $version"
git -C "$updates" show --stat --format='%s' HEAD
read -r -p "推送到更新源（推送后 Runtime 即开始收到 ${version}）？[y/N] " answer
if [[ $answer == [yY] ]]; then
  git -C "$updates" push origin main
else
  echo "未推送：$updates 里已有提交，推送后客户端才会收到更新。" >&2
fi
