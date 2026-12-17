#!/usr/bin/env bash
# 词元工坊 Runtime 一键安装（Linux x64）：
#
#   curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
#
# 管道里带不了参数，要改行为就用环境变量或先下载再运行：
#   --version <版本>        装指定版本（默认最新版；也可 TOKENWORKS_VERSION）
#   --channel development   装测试包（默认 stable；也可 TOKENWORKS_CHANNEL）
#   --prefix <目录>         安装前缀（默认 ~/.local/tokenworks；也可 TOKENWORKS_PREFIX）
#   --repo <owner/repo>     发行仓库（默认 Enthusjast/tokenworks-server；也可 TOKENWORKS_REPO）
#   -h, --help
#
# 镜像或自建环境：TOKENWORKS_BASE_URL（默认 https://github.com）、TOKENWORKS_API_URL（默认 https://api.github.com）。
# 装完的升级与回退由 `tokenworks update` 负责。
set -euo pipefail

REPO=${TOKENWORKS_REPO:-Enthusjast/tokenworks-server}
BASE_URL=${TOKENWORKS_BASE_URL:-https://github.com}
API_URL=${TOKENWORKS_API_URL:-https://api.github.com}
CHANNEL=${TOKENWORKS_CHANNEL:-stable}
VERSION=${TOKENWORKS_VERSION:-}
PREFIX=${TOKENWORKS_PREFIX:-}
ASSET_PATTERN='tokenworks-runtime-%s-linux-x64.tar.zst'
STABLE_TAG='^v[0-9]+\.[0-9]+\.[0-9]+$'
TEST_TAG='^v[0-9]+\.[0-9]+\.[0-9]+-test\.[0-9]{8}\.[0-9]+$'

say() { printf '%s\n' "$*"; }
die() { printf '安装失败：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
用法：curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
  --version <版本>       装指定版本（默认最新版；也可 TOKENWORKS_VERSION）
  --channel development  装测试包（默认 stable；也可 TOKENWORKS_CHANNEL）
  --prefix <目录>        安装前缀（默认 ~/.local/tokenworks；也可 TOKENWORKS_PREFIX）
  --repo <owner/repo>    发行仓库（默认 Enthusjast/tokenworks-server；也可 TOKENWORKS_REPO）
  -h, --help
镜像或自建环境：TOKENWORKS_BASE_URL、TOKENWORKS_API_URL
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version 需要一个版本号"; VERSION=$2; shift 2 ;;
    --channel) [ $# -ge 2 ] || die "--channel 需要 stable 或 development"; CHANNEL=$2; shift 2 ;;
    --prefix) [ $# -ge 2 ] || die "--prefix 需要一个目录"; PREFIX=$2; shift 2 ;;
    --repo) [ $# -ge 2 ] || die "--repo 需要 owner/repo"; REPO=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "不认识的参数：$1（--help 看用法）" ;;
  esac
done

[ "$(id -u)" != "0" ] || die "请用普通用户运行：Runtime 是用户态进程，不需要 root。"
[ "$(uname -s)" = "Linux" ] || die "只支持 Linux（当前 $(uname -s)）。"
case "$(uname -m)" in
  x86_64|amd64) ;;
  *) die "只支持 x86_64（当前 $(uname -m)）。" ;;
esac
case "$CHANNEL" in
  stable|development) ;;
  *) die "渠道只有 stable 和 development：$CHANNEL" ;;
esac

if command -v curl >/dev/null 2>&1; then
  CURL=curl
elif command -v wget >/dev/null 2>&1; then
  CURL=
else
  die "需要 curl 或 wget。"
fi
command -v tar >/dev/null 2>&1 || die "需要 tar。"
tar --help 2>/dev/null | grep -q -- --zstd || die "需要支持 --zstd 的 tar 和 zstd（Debian/Ubuntu：apt install zstd）。"
command -v zstd >/dev/null 2>&1 || die "需要 zstd（Debian/Ubuntu：apt install zstd）。"
command -v sha256sum >/dev/null 2>&1 || die "需要 sha256sum（coreutils）。"

# 下载约 0.9 GB，解压约 1.6 GB：先看临时目录和安装前缀所在磁盘够不够。
need_kb=2600000
for dir in "${TMPDIR:-/tmp}" "$(dirname "${PREFIX:-$HOME/.local/tokenworks}")"; do
  mkdir -p "$dir" 2>/dev/null || true
  avail=$(df -Pk "$dir" 2>/dev/null | awk 'NR == 2 { print $4 }')
  [ -n "${avail:-}" ] && [ "$avail" -ge "$need_kb" ] || die "磁盘空间不足：$dir 只剩 ${avail:-0} KB，至少需要约 2.6 GB。"
done

fetch() { # fetch <地址> <输出文件>
  if [ -n "$CURL" ]; then
    curl -fsSL --retry 3 --retry-delay 2 -o "$2" "$1"
  else
    wget -q -O "$2" "$1"
  fi
}

fetch_text() { # fetch_text <地址>
  if [ -n "$CURL" ]; then
    curl -fsSL --retry 3 --retry-delay 2 "$1"
  else
    wget -q -O - "$1"
  fi
}

# 版本与标签
if [ -n "$VERSION" ]; then
  VERSION=${VERSION#v}
  [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+(-test\.[0-9]{8}\.[0-9]+)?$ ]] || die "版本号应为 0.3.4 或 0.3.4-test.<日期>.<序号>：$VERSION"
  TAG="v$VERSION"
else
  # GitHub 的发布列表按时间倒序：取第一个符合渠道命名规则的标签。
  pattern=$STABLE_TAG
  [ "$CHANNEL" = development ] && pattern=$TEST_TAG
  listing=$(fetch_text "$API_URL/repos/$REPO/releases?per_page=30" 2>/dev/null || true)
  TAG=$(printf '%s' "$listing" | grep -o '"tag_name": *"[^"]*"' | sed 's/.*: *"//; s/"$//' | grep -E "$pattern" | head -n 1 || true)
  if [ -z "$TAG" ] && [ "$CHANNEL" = stable ]; then
    # 列表接口不可用（多半是限流）时，退回 /releases/latest 的跳转。
    location=$(curl -fsSI "$BASE_URL/$REPO/releases/latest" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }' | tail -n 1 || true)
    candidate=${location##*/}
    printf '%s' "$candidate" | grep -Eq "$pattern" && TAG=$candidate
  fi
  [ -n "$TAG" ] || die "在 $REPO 的 $CHANNEL 渠道没找到可用版本。指定版本：--version <版本>，或改用 --channel development。"
  VERSION=${TAG#v}
fi

file=$(printf "$ASSET_PATTERN" "$VERSION")
url="$BASE_URL/$REPO/releases/download/$TAG/$file"

work=$(mktemp -d "${TMPDIR:-/tmp}/tokenworks-install-XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM

say "版本：$VERSION（$CHANNEL）"
say "下载中（约 0.9 GB）：$url"
fetch "$url" "$work/$file" || die "下载失败：$url"
fetch "$url.sha256" "$work/$file.sha256" || die "下载校验文件失败：$url.sha256"
say "核对 SHA-256…"
(cd "$work" && sha256sum -c "$file.sha256" >/dev/null) || die "SHA-256 不一致，放弃安装。"

# 包里自带安装脚本（校验与切换 current 都在它里面），这里只负责把它取出来。
tar --zstd -xf "$work/$file" -C "$work" ./install.sh 2>/dev/null || tar --zstd -xf "$work/$file" -C "$work" install.sh \
  || die "包里没有 install.sh：$file 不是词元工坊 Runtime 包。"
[ -f "$work/install.sh" ] || die "包里没有 install.sh：$file 不是词元工坊 Runtime 包。"

prefix=${PREFIX:-$HOME/.local/tokenworks}
# 前缀给成相对路径时，包里的安装脚本会把 current 与启动器建成相对自身的符号链接：先换成绝对路径。
mkdir -p "$prefix"
prefix=$(cd "$prefix" && pwd)
sh "$work/install.sh" "$work/$file" "$prefix"

bin="$HOME/.local/bin"
case ":$PATH:" in
  *":$bin:"*) ;;
  *)
    say ""
    say "$bin 不在 PATH 里，加一行到你的 shell 配置："
    case "$(basename "${SHELL:-/bin/bash}")" in
      zsh) say "  echo 'export PATH=\"$bin:\$PATH\"' >> ~/.zshrc && source ~/.zshrc" ;;
      *) say "  echo 'export PATH=\"$bin:\$PATH\"' >> ~/.bashrc && source ~/.bashrc" ;;
    esac
    ;;
esac

say ""
if [ "$prefix" != "$HOME/.local/tokenworks" ]; then
  say "装到了自定义前缀 $prefix：运行命令时带上 TOKENWORKS_PREFIX=$prefix。"
fi
say "检查安装：tokenworks doctor（PATH 没配好就先用 $HOME/.local/bin/tokenworks）"
say "装过旧版并正在运行的话，先 tokenworks restart 切到新版本。"
