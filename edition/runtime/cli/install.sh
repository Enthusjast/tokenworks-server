#!/bin/sh
# 词元工坊 Runtime 安装脚本（docs/planning/TOKENWORKS-RUNTIME.md §4）。
#
#   sh install.sh <tokenworks-runtime-<版本>-linux-x64.tar.zst> [安装前缀]
#
# 默认前缀 ~/.local/tokenworks，可用 TOKENWORKS_PREFIX 或第二个参数覆盖。
# 发行包不签名：给了同名的 .sha256 就核对；升级与回退由 `tokenworks update` 负责。
set -eu

archive=${1:-}
prefix=${2:-${TOKENWORKS_PREFIX:-$HOME/.local/tokenworks}}
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  echo "用法：sh install.sh <tokenworks-runtime-<版本>-linux-x64.tar.zst> [安装前缀]" >&2
  exit 1
fi
case "$archive" in
  *.tar.zst) ;;
  *) echo "只接受 .tar.zst 包：$archive" >&2; exit 1 ;;
esac

if [ -f "$archive.sha256" ]; then
  echo "核对 SHA-256…"
  (cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256" >/dev/null)
fi

if ! command -v tar >/dev/null 2>&1 || ! tar --help 2>/dev/null | grep -q -- --zstd; then
  echo "需要支持 --zstd 的 tar 和 zstd（Debian/Ubuntu：apt install zstd）。" >&2
  exit 1
fi

# 前缀给成相对路径时，current 与启动器会变成相对自身的符号链接：先换成绝对路径。
mkdir -p "$prefix"
prefix=$(cd "$prefix" && pwd)

versions="$prefix/versions"
staging="$versions/.staging-$$"
mkdir -p "$staging" "$prefix"
trap 'rm -rf "$staging"' EXIT INT TERM
tar --zstd -xf "$archive" -C "$staging"

build="$staging/share/build.json"
if [ ! -f "$build" ]; then
  echo "包里没有 share/build.json：$archive 不是词元工坊 Runtime 包。" >&2
  exit 1
fi
version=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$build" | head -n 1)
if [ -z "$version" ]; then
  echo "读不出版本号：$build" >&2
  exit 1
fi

target="$versions/$version"
rm -rf "$target"
mv "$staging" "$target"
trap - EXIT INT TERM

# 原子切换 current：先建临时符号链接，再改名覆盖。
ln -sfn "$target" "$prefix/.current-$$"
mv -Tf "$prefix/.current-$$" "$prefix/current"

mkdir -p "$HOME/.local/bin"
ln -sfn "$prefix/current/bin/tokenworks" "$HOME/.local/bin/tokenworks"

echo "已安装 Runtime $version：$target"
echo "命令：$HOME/.local/bin/tokenworks"
echo "下一步：tokenworks start && tokenworks login"
