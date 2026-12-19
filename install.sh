#!/usr/bin/env bash
# 词元工坊 Runtime 一键安装（Linux x64）：
#
#   curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
#
# 管道里带不了参数，要改行为就用环境变量或先下载再运行：
#   --version <版本>        只装这个版本（默认装渠道的最新版；也可 TOKENWORKS_VERSION）
#   --channel development   装测试包（默认 stable；也可 TOKENWORKS_CHANNEL）
#   --prefix <目录>         安装前缀（默认 ~/.local/tokenworks；也可 TOKENWORKS_PREFIX）
#   --repo <owner/repo>     发行仓库（默认 Enthusjast/tokenworks-server；也可 TOKENWORKS_REPO）
#   -h, --help
#
# 信任链与 `tokenworks update` 是同一套：渠道清单 latest-runtime-linux-x64.json 由发行方的 Ed25519 私钥签名，
# 包按清单里的字节数、SHA-256、SHA-512 核对，解包后包内安装脚本再按 share/manifest.json 逐文件核对。
# 自建镜像或换仓库时必须显式给出对应的公钥（TOKENWORKS_UPDATE_PUBLIC_KEY），只换地址不算数。
set -euo pipefail

DEFAULT_REPO=Enthusjast/tokenworks-server
DEFAULT_BASE_URL=https://github.com
# edition/publisher/runtime-updates.json 的 publicKey：Ed25519 原始公钥（32 字节）的 base64。
DEFAULT_PUBLIC_KEY='Lnn18hRPBncfC7++mqOFzwaXgA0RcY7ZqCe0vzFVZWw='

REPO=${TOKENWORKS_REPO:-$DEFAULT_REPO}
BASE_URL=${TOKENWORKS_BASE_URL:-$DEFAULT_BASE_URL}
CHANNEL=${TOKENWORKS_CHANNEL:-stable}
VERSION=${TOKENWORKS_VERSION:-}
PREFIX=${TOKENWORKS_PREFIX:-}
TARGET=runtime-linux-x64
MANIFEST="latest-$TARGET.json"
DISTRIBUTION=tokenworks-runtime
VERSION_PATTERN='^0\.(2\.2[0-9][0-9]|3\.[1-9][0-9]*)(-test\.[0-9]{8}\.[1-9][0-9]*)?$'

say() { printf '%s\n' "$*"; }
die() { printf '安装失败：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
用法：curl -fsSL https://raw.githubusercontent.com/Enthusjast/tokenworks-server/main/install.sh | bash
  --version <版本>       只装这个版本（默认装渠道的最新版；也可 TOKENWORKS_VERSION）
  --channel development  装测试包（默认 stable；也可 TOKENWORKS_CHANNEL）
  --prefix <目录>        安装前缀（默认 ~/.local/tokenworks；也可 TOKENWORKS_PREFIX）
  --repo <owner/repo>    发行仓库（默认 Enthusjast/tokenworks-server；也可 TOKENWORKS_REPO）
  -h, --help
自建镜像或换仓库：TOKENWORKS_BASE_URL、TOKENWORKS_REPO，并给出对应的 TOKENWORKS_UPDATE_PUBLIC_KEY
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
if [ -n "$VERSION" ]; then
  VERSION=${VERSION#v}
  [[ $VERSION =~ $VERSION_PATTERN ]] || die "版本号应为 0.3.4 或 0.3.4-test.<日期>.<序号>：$VERSION"
fi
case "$BASE_URL" in
  https://*) ;;
  *) die "发行源地址必须是 https：$BASE_URL" ;;
esac
BASE_URL=${BASE_URL%/}

command -v tar >/dev/null 2>&1 || die "需要 tar。"
command -v zstd >/dev/null 2>&1 || die "需要 zstd（Debian/Ubuntu：apt install zstd）。"
command -v sha256sum >/dev/null 2>&1 || die "需要 sha256sum（coreutils）。"
command -v openssl >/dev/null 2>&1 || die "需要 openssl（3.0 及以上）验证更新清单的签名。"
# 能力检查先收进变量再判断：管道里 grep -q 先退出可能让对方收到 SIGPIPE，pipefail 下会被误判成不支持。
tar_help=$(tar --help 2>/dev/null || true)
case "$tar_help" in
  *--zstd*) ;;
  *) die "需要支持 --zstd 的 tar（Debian/Ubuntu：apt install zstd）。" ;;
esac
pkeyutl_help=$(openssl pkeyutl -help 2>&1 || true)
case "$pkeyutl_help" in
  *-rawin*) ;;
  *) die "系统的 openssl 不支持 Ed25519 验签（需要 3.0 及以上）。" ;;
esac
if command -v curl >/dev/null 2>&1; then
  CURL=curl
elif command -v wget >/dev/null 2>&1; then
  CURL=
else
  die "需要 curl 或 wget。"
fi

# 下载与解包约 2.6 GB：先看临时目录和安装前缀所在磁盘够不够。
need_kb=2600000
for dir in "${TMPDIR:-/tmp}" "$(dirname "${PREFIX:-$HOME/.local/tokenworks}")"; do
  mkdir -p "$dir" 2>/dev/null || true
  avail=$(df -Pk "$dir" 2>/dev/null | awk 'NR == 2 { print $4 }')
  [ -n "${avail:-}" ] && [ "$avail" -ge "$need_kb" ] || die "磁盘空间不足：$dir 只剩 ${avail:-0} KB，至少需要约 2.6 GB。"
done

work=$(mktemp -d "${TMPDIR:-/tmp}/tokenworks-install-XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM

# 第 3 个参数是最长下载时间（秒）：清单与签名是几十 KB 的小文件，包按大小估一个宽裕的上限。
fetch() { # fetch <地址> <输出文件> [最长秒数]
  if [ -n "$CURL" ]; then
    curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 20 --max-time "${3:-120}" --retry 3 --retry-delay 2 -o "$2" "$1"
  else
    wget -q --https-only --timeout=20 -O "$2" "$1"
  fi
}

# 公钥：默认发行源用内置的那一把；自建镜像或换仓库必须显式给出。
if [ "$REPO" != "$DEFAULT_REPO" ] || [ "$BASE_URL" != "$DEFAULT_BASE_URL" ]; then
  PUBLIC_KEY=${TOKENWORKS_UPDATE_PUBLIC_KEY:-}
  [ -n "$PUBLIC_KEY" ] || die "发行源 $BASE_URL/$REPO 不是默认发行源，必须显式提供更新公钥：TOKENWORKS_UPDATE_PUBLIC_KEY=<Ed25519 原始公钥的 base64>"
else
  PUBLIC_KEY=${TOKENWORKS_UPDATE_PUBLIC_KEY:-$DEFAULT_PUBLIC_KEY}
fi
key_bin="$work/key.bin"
printf '%s' "$PUBLIC_KEY" | base64 -d > "$key_bin" 2>/dev/null || die "更新公钥不是合法的 base64"
[ "$(wc -c < "$key_bin" | tr -d ' ')" -eq 32 ] || die "更新公钥应为 32 字节的 Ed25519 原始公钥（base64）"
# 原始公钥补上 Ed25519 的 SPKI 头，转成 openssl 认的 PEM。
{
  printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'
  cat "$key_bin"
} > "$work/key.der"
{
  printf -- '-----BEGIN PUBLIC KEY-----\n'
  base64 < "$work/key.der" | fold -w 64
  printf -- '-----END PUBLIC KEY-----\n'
} > "$work/key.pem"

# 渠道清单与签名。
base="$BASE_URL/$REPO/releases/download/$CHANNEL"
say "更新源：$base/$MANIFEST"
fetch "$base/$MANIFEST" "$work/$MANIFEST" || die "下载更新清单失败：$base/$MANIFEST"
fetch "$base/$MANIFEST.sig" "$work/$MANIFEST.sig" || die "下载更新清单的签名失败：$base/$MANIFEST.sig"
base64 -d < "$work/$MANIFEST.sig" > "$work/sig.bin" 2>/dev/null || die "清单签名不是合法的 base64"
[ "$(wc -c < "$work/sig.bin" | tr -d ' ')" -eq 64 ] || die "清单签名应为 64 字节的 Ed25519 签名"
openssl pkeyutl -verify -pubin -inkey "$work/key.pem" -rawin -in "$work/$MANIFEST" -sigfile "$work/sig.bin" >/dev/null 2>&1 \
  || die "更新清单的签名无效：清单被替换过，或公钥与这个发行源不匹配"
say "清单签名有效。"

# 清单由发行方按固定格式生成，每个字段一行；这里按行取值，缺哪个都算无效。
json_string() { sed -n "s/^[[:space:]]*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\"[[:space:]]*,\{0,1\}[[:space:]]*\$/\1/p" "$work/$MANIFEST" | head -n 1; }
json_number() { sed -n "s/^[[:space:]]*\"$1\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\)[[:space:]]*,\{0,1\}[[:space:]]*\$/\1/p" "$work/$MANIFEST" | head -n 1; }

[ "$(json_number schemaVersion)" = 1 ] || die "清单的 schemaVersion 不是 1"
[ "$(json_string distribution)" = "$DISTRIBUTION" ] || die "清单不是词元工坊 Runtime 的更新清单"
[ "$(json_string channel)" = "$CHANNEL" ] || die "清单属于 $(json_string channel) 渠道，不是 $CHANNEL"
[ "$(json_string target)" = "$TARGET" ] || die "清单的目标平台不是 $TARGET"
version=$(json_string version)
[[ $version =~ $VERSION_PATTERN ]] || die "清单里的版本号不合法：$version"
if [ "$CHANNEL" = stable ] && [[ $version == *-* ]]; then die "stable 渠道的清单里是测试包：$version"; fi
if [ -n "$VERSION" ] && [ "$VERSION" != "$version" ]; then die "$CHANNEL 渠道的清单版本是 $version，不是指定的 $VERSION"; fi
expires=$(json_string expiresAt)
expires_epoch=$(date -u -d "$expires" +%s 2>/dev/null) || die "清单里的过期时间读不出来：$expires"
[ "$expires_epoch" -gt "$(date -u +%s)" ] || die "更新清单已过期（$expires）；请让发行方重新签发"

[ "$(grep -c '"flavor"' "$work/$MANIFEST")" -eq 1 ] || die "清单里应当恰好有一个产物"
[ "$(json_string flavor)" = tarball ] && [ "$(json_string shell)" = runtime ] || die "清单里的产物不是 Runtime 包"
file=$(json_string fileName)
[ "$file" = "tokenworks-runtime-$version-linux-x64.tar.zst" ] || die "清单里的包名与版本不符：$file"
bytes=$(json_number bytes)
[ -n "$bytes" ] && [ "$bytes" -gt 0 ] || die "清单里的字节数不合法：$bytes"
sha256=$(json_string sha256)
[[ $sha256 =~ ^[a-f0-9]{64}$ ]] || die "清单里的 SHA-256 不合法"
sha512=$(json_string sha512)
printf '%s' "$sha512" | base64 -d > "$work/sha512.bin" 2>/dev/null || die "清单里的 SHA-512 不是合法的 base64"
[ "$(wc -c < "$work/sha512.bin" | tr -d ' ')" -eq 64 ] || die "清单里的 SHA-512 应为 64 字节"
url=$(json_string url)
[ "$url" = "$base/$file" ] || die "清单里的下载地址不是 $base/$file"
[ "$(json_string sha256Url)" = "$url.sha256" ] || die "清单里的校验文件地址不是 $url.sha256"

say "版本：$version（$CHANNEL）"
say "下载中（$bytes 字节）：$url"
# 每秒至少 100 KB 的下限：0.9 GB 的包给两小时，校园网慢也不会被掐掉。
fetch "$url" "$work/$file" "$(( bytes / 102400 + 1800 ))" || die "下载失败：$url"
[ "$(wc -c < "$work/$file" | tr -d ' ')" = "$bytes" ] || die "下载的文件大小与清单不一致"
[ "$(sha256sum < "$work/$file" | cut -d' ' -f1)" = "$sha256" ] || die "下载的文件 SHA-256 与清单不一致"
[ "$(openssl dgst -sha512 -binary < "$work/$file" | openssl base64 -A)" = "$sha512" ] || die "下载的文件 SHA-512 与清单不一致"
say "摘要核对通过。"

# 包里自带安装脚本（解包边界、清单核对与切换 current 都在它里面），这里只负责把它取出来。
tar --zstd -xf "$work/$file" -C "$work" ./install.sh 2>/dev/null || tar --zstd -xf "$work/$file" -C "$work" install.sh \
  || die "包里没有 install.sh：$file 不是词元工坊 Runtime 包。"
[ -f "$work/install.sh" ] || die "包里没有 install.sh：$file 不是词元工坊 Runtime 包。"

prefix=${PREFIX:-$HOME/.local/tokenworks}
# 前缀给成相对路径时，包里的安装脚本会把 current 与启动器建成相对自身的符号链接：先换成绝对路径。
mkdir -p "$prefix"
prefix=$(cd "$prefix" && pwd)
TOKENWORKS_PACKAGE_VERIFIED=1 sh "$work/install.sh" "$work/$file" "$prefix"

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
