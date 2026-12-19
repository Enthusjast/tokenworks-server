#!/bin/sh
# 词元工坊 Runtime 安装脚本（包内）。
#
#   sh install.sh <tokenworks-runtime-<版本>-linux-x64.tar.zst> [安装前缀]
#
# 默认前缀 ~/.local/tokenworks，可用 TOKENWORKS_PREFIX 或第二个参数覆盖。
# 一键安装脚本（仓库根目录的 install.sh）先按签名清单核对包的字节数与摘要，再带着
# TOKENWORKS_PACKAGE_VERIFIED=1 调这里；手动安装时给了同名的 .sha256 就核对。
# 无论哪条路，解包后都按包内的 share/manifest.json 把整棵树逐文件核对一遍。
set -eu

MAX_ENTRIES=200000

die() { echo "安装失败：$*" >&2; exit 1; }

archive=${1:-}
prefix=${2:-${TOKENWORKS_PREFIX:-$HOME/.local/tokenworks}}
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  echo "用法：sh install.sh <tokenworks-runtime-<版本>-linux-x64.tar.zst> [安装前缀]" >&2
  exit 1
fi
case "$archive" in
  *.tar.zst) ;;
  *) die "只接受 .tar.zst 包：$archive" ;;
esac

if [ -f "$archive.sha256" ]; then
  echo "核对 SHA-256…"
  (cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256" >/dev/null) || die "SHA-256 不一致"
fi

command -v tar >/dev/null 2>&1 || die "需要 tar"
tar --help 2>/dev/null | grep -q -- --zstd || die "需要支持 --zstd 的 tar 和 zstd（Debian/Ubuntu：apt install zstd）"

# 解包前先看清单：路径都在包内（相对路径、没有 ..），只有普通文件和目录，没有符号链接与硬链接，条目数有上限。
# tar -tvf 的一行是「类型与权限 属主 大小 日期时间 名字」；日期有两种写法（YYYY-MM-DD HH:MM 与 Mon DD YYYY），
# 包里的时间戳钉在提交时间上，放久了会落到后一种，所以按日期的形状定位名字，不按字段数。
echo "检查包的目录结构…"
entries=$(LC_ALL=C tar --zstd -tvf "$archive" | awk -v limit="$MAX_ENTRIES" '
  {
    type = substr($0, 1, 1)
    if (type != "-" && type != "d") { print "不允许的条目类型：" $0 > "/dev/stderr"; bad = 1; next }
    if (match($0, /[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9](:[0-9][0-9])? /)) name = substr($0, RSTART + RLENGTH)
    else if (match($0, /[A-Z][a-z][a-z] +[0-9]+ +[0-9][0-9][0-9][0-9] /)) name = substr($0, RSTART + RLENGTH)
    else { print "无法解析的条目：" $0 > "/dev/stderr"; bad = 1; next }
    if (name != "." && name !~ /^\.\//) { print "路径不在包内：" name > "/dev/stderr"; bad = 1; next }
    if (name ~ /(^|\/)\.\.(\/|$)/) { print "路径越界：" name > "/dev/stderr"; bad = 1; next }
    if (++count > limit) { print "条目数超过上限 " limit > "/dev/stderr"; bad = 1; exit }
  }
  END { if (bad) exit 1; print count + 0 }') || die "包的目录结构没有通过检查"
echo "共 $entries 个条目。"

# 前缀给成相对路径时，current 与启动器会变成相对自身的符号链接：先换成绝对路径。
mkdir -p "$prefix"
prefix=$(cd "$prefix" && pwd)

versions="$prefix/versions"
staging="$versions/.staging-$$"
mkdir -p "$staging"
trap 'rm -rf "$staging"' EXIT INT TERM
tar --zstd -xf "$archive" -C "$staging" --no-same-owner --no-same-permissions

build="$staging/share/build.json"
[ -f "$build" ] || die "包里没有 share/build.json：$archive 不是词元工坊 Runtime 包"

# 按包内清单逐文件核对（大小与 SHA-256），并确认没有清单外的文件。
# 一键安装已经按签名清单核对过整个包，自带的 Node 可以放心用；手动安装时优先用系统 Node。
if [ "${TOKENWORKS_PACKAGE_VERIFIED:-}" = 1 ]; then
  node_bin="$staging/runtime/node/bin/node"
elif command -v node >/dev/null 2>&1; then
  node_bin=node
else
  node_bin="$staging/runtime/node/bin/node"
fi
[ -x "$node_bin" ] || [ "$node_bin" = node ] || die "包里没有可用的 Node（runtime/node/bin/node）"
echo "按包内清单核对文件…"
summary=$("$node_bin" "$staging/lib/tokenworks/verify-package.mjs" "$staging") || die "包与包内清单不一致"
version=$(printf '%s\n' "$summary" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
[ -n "$version" ] || die "读不出版本号：$build"
echo "清单核对通过：$summary"

target="$versions/$version"
rm -rf "$target"
mv "$staging" "$target"
trap - EXIT INT TERM

# 原子切换 current：先建临时符号链接，再改名覆盖。
ln -sfn "$target" "$prefix/.current-$$"
mv -Tf "$prefix/.current-$$" "$prefix/current"

mkdir -p "$HOME/.local/bin"
ln -sfn "$prefix/current/bin/tokenworks" "$HOME/.local/bin/tokenworks"

# 默认安装的按需组件（§12.3）：核心包之外的浏览器、Office、媒体处理各自成包，签名清单与核心包同一套。
# 装不上不影响核心安装：之后可以运行 tokenworks component install <id> 补装。
node_installed="$target/runtime/node/bin/node"
if [ -x "$node_installed" ] && [ -f "$target/share/components.json" ]; then
  defaults=$("$node_installed" -e '
    const fs = require("node:fs")
    try {
      const document = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
      process.stdout.write((document.components ?? []).filter(entry => entry.default === true).map(entry => entry.id).join("\n"))
    } catch { /* 组件清单读不了：这个版本不拆分。 */ }
  ' "$target/share/components.json" 2>/dev/null || true)
  for id in $defaults; do
    echo "安装组件 $id…"
    TOKENWORKS_PREFIX="$prefix" "$node_installed" "$target/bin/tokenworks.mjs" component install "$id" --yes \
      || echo "组件 $id 没有装上（核心安装不受影响）；之后可以运行 tokenworks component install $id。" >&2
  done
fi

echo "已安装 Runtime $version：$target"
echo "命令：$HOME/.local/bin/tokenworks"
echo "下一步：tokenworks start && tokenworks login"
