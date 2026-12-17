# shellcheck shell=bash
# 准备 desktop.lock.json 锁定的 Node（posix 构建脚本共用，审计 1215 R6 第 ② 步）。用 source 引入，不是 Node 脚本：
# 这一步正是在准备可信的 Node，所以全程不执行 PATH 上的 node，锁文件只用 python3 读。Windows 用 Build-Desktop.ps1 的 Use-PinnedNode。
#
#   source tools/build/pinned-node.sh
#   use_pinned_node <解压目录> <归档缓存目录> [<手放归档目录>]
#
# - 按 uname 选 linux-x64 或 darwin-arm64，锁字段分别是 nodeLinuxSHA256、nodeMacArm64SHA256（Mac 另核 nodeMacArm64BinarySHA256）。
# - 归档缓存目录里的 node-v<版本>-<平台>.tar.xz 按锁定的 SHA-256 核对，对上就复用；没有或对不上时，
#   先试手放归档目录里的同名文件（mini 访问 nodejs.org 不稳，见 docs/ops/MAC-RUNNER.md），再从 nodejs.org 下载，
#   都先写到 .part、核对通过才 mv 成正式文件名。
# - 每次都删掉解压目录里旧的 node-v<版本>-<平台>/ 再重新解压（审计 2026-11-24 L21：不信任上次解压出的文件），
#   然后核对 node --version，Mac 再核对 bin/node 的哈希，最后把 bin 放到 PATH 最前面，并设 PINNED_NODE_BIN。
# - 任何一步不对就在 stderr 说明并返回非零，不退回 PATH 上的 node。
# 锁文件是本文件所在仓库根目录的 desktop.lock.json（tools/build/ 往上两级），不读环境变量。

_pinned_node_lock_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)/desktop.lock.json"

_pinned_node_lock() {
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$_pinned_node_lock_file" "$1"
}

_pinned_node_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# 文件存在且 SHA-256 等于期望值。
_pinned_node_ok() {
  [[ -f $1 && $(_pinned_node_sha256 "$1") == "$2" ]]
}

use_pinned_node() {
  local extract_dir=${1:?use_pinned_node: pass the extract directory}
  local cache_dir=${2:?use_pinned_node: pass the archive cache directory}
  local manual_dir=${3:-}
  local version platform hash_field binary_field='' expected name archive bin actual
  version=$(_pinned_node_lock node) || { echo "pinned-node: cannot read node from $_pinned_node_lock_file" >&2; return 1; }
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "pinned-node: desktop.lock.json node '$version' is not a version" >&2; return 1; }
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) platform=linux-x64 hash_field=nodeLinuxSHA256 ;;
    Darwin-arm64) platform=darwin-arm64 hash_field=nodeMacArm64SHA256 binary_field=nodeMacArm64BinarySHA256 ;;
    *) echo 'pinned-node: macOS arm64 or Linux x64 host required' >&2; return 1 ;;
  esac
  expected=$(_pinned_node_lock "$hash_field") || return 1
  [[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo "pinned-node: desktop.lock.json $hash_field is not a SHA-256" >&2; return 1; }
  name="node-v$version-$platform"
  archive="$cache_dir/$name.tar.xz"
  mkdir -p "$extract_dir" "$cache_dir" || return 1

  if _pinned_node_ok "$archive" "$expected"; then
    echo "pinned-node: $name.tar.xz in $cache_dir matches desktop.lock.json; reusing it" >&2
  else
    [[ -e $archive ]] && echo "pinned-node: $archive does not match desktop.lock.json; fetching it again" >&2
    rm -f "$archive.part"
    if [[ -n $manual_dir ]] && _pinned_node_ok "$manual_dir/$name.tar.xz" "$expected"; then
      echo "pinned-node: using the hand-placed $manual_dir/$name.tar.xz" >&2
      cp "$manual_dir/$name.tar.xz" "$archive.part" || return 1
    else
      curl -fL "https://nodejs.org/dist/v$version/$name.tar.xz" -o "$archive.part" || { rm -f "$archive.part"; echo "pinned-node: downloading $name.tar.xz failed" >&2; return 1; }
    fi
    if ! _pinned_node_ok "$archive.part" "$expected"; then
      rm -f "$archive.part"
      echo "pinned-node: downloaded $name.tar.xz does not match desktop.lock.json $hash_field" >&2
      return 1
    fi
    mv -f "$archive.part" "$archive" || return 1
  fi

  rm -rf "${extract_dir:?}/$name" || return 1
  tar -xJf "$archive" -C "$extract_dir" || { echo "pinned-node: extracting $archive failed" >&2; return 1; }
  bin="$extract_dir/$name/bin"
  if [[ -n $binary_field ]]; then
    actual=$(_pinned_node_sha256 "$bin/node") || return 1
    [[ $actual == "$(_pinned_node_lock "$binary_field")" ]] || { echo "pinned-node: $bin/node does not match desktop.lock.json $binary_field" >&2; return 1; }
  fi
  actual=$("$bin/node" --version) || { echo "pinned-node: $bin/node does not run" >&2; return 1; }
  [[ $actual == "v$version" ]] || { echo "pinned-node: $bin/node reports $actual, desktop.lock.json wants v$version" >&2; return 1; }
  export PATH="$bin:$PATH"
  PINNED_NODE_BIN=$bin
  echo "pinned-node: using Node v$version from $bin" >&2
}
