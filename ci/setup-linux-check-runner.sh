#!/usr/bin/env bash
# 把一台 Ubuntu 桌面（24.04 及以上，x86_64）准备成不受保护的 Linux 开发 Runner：
# 分担 check，并在 dev 上打 Linux 未签名测试包（只归档在本机，可直接在桌面上验收）。
#
# 用法（在这台机器上，用有 sudo 的账号）：
#   sudo bash ci/setup-linux-check-runner.sh
# 运行中会提示粘贴 Runner 令牌（glrt-…，不回显，不写进命令历史）。令牌在
# git.ustc.edu.cn 项目 → Settings → CI/CD → Runners → New project runner 创建：
#   标签 tokenworks,dev,linux-dev；不勾 Run untagged jobs；不勾 Protected。
#
# 这台 Runner 运行未审的合并请求代码，所以：
#   - 作业以独立的普通用户 gitlab-runner 运行，没有 sudo，读不到其他用户的主目录；
#   - 机器上不放签名材料、rclone 远端或任何发布凭据；
#   - 不加 linux 或 windows 标签，否则会接到正式版、签名演练和 Windows 作业；
#     测试包作业用专门的 linux-dev 标签。
# 受保护 dev 上的 Linux 测试包由同一台机器上另一个受保护 Runner 打（标签 tokenworks,linux-dev-protected，
# 用户 tw-protected），本脚本不装它，步骤见 docs/official-desktop/CI-STRATEGY.md「token-dev 上的两个 Runner」。
# 工具链固定版本、校验哈希后装到 /opt/tokenworks-toolchain（与 Windows 开发机一致：
# Node 与 desktop.lock.json 的 node 一致、PowerShell 7）。打包作业按锁文件自取 Node，这里的只给 check 作业用。
set -euo pipefail

NODE_VERSION=${NODE_VERSION:-24.24.0}
PWSH_VERSION=${PWSH_VERSION:-7.7.0}
GITLAB_URL=${GITLAB_URL:-https://git.ustc.edu.cn}
RUNNER_USER=gitlab-runner
TOOLS=/opt/tokenworks-toolchain

[ "$(id -u)" -eq 0 ] || { echo "请用 sudo 运行" >&2; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "只支持 x86_64" >&2; exit 1; }

step() { printf '\n== %s\n' "$*"; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT

step "系统软件包"
apt-get update -q
# 后一行是 Linux 测试包的构建依赖（docs/ops/LINUX-RUNNER.md），不含 rclone：测试包不上云盘。
DEBIAN_FRONTEND=noninteractive apt-get install -yq git ca-certificates wget curl xz-utils python3 \
  build-essential cmake pkg-config rsync zip unzip xauth xvfb dbus gnome-keyring

mkdir -p "$TOOLS"

step "Node.js $NODE_VERSION"
if [ "$("$TOOLS/node/bin/node" -v 2>/dev/null)" != "v$NODE_VERSION" ]; then
  f=node-v$NODE_VERSION-linux-x64.tar.xz
  wget -q -P "$work" "https://nodejs.org/dist/v$NODE_VERSION/$f" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
  (cd "$work" && grep " $f\$" SHASUMS256.txt | sha256sum -c -)
  rm -rf "$TOOLS/node" && mkdir "$TOOLS/node" && tar xJf "$work/$f" -C "$TOOLS/node" --strip-components 1
fi

step "PowerShell $PWSH_VERSION"
if ! "$TOOLS/pwsh/pwsh" -v 2>/dev/null | grep -q " $PWSH_VERSION\$"; then
  f=powershell-$PWSH_VERSION-linux-x64.tar.gz
  base=https://github.com/PowerShell/PowerShell/releases/download/v$PWSH_VERSION
  wget -q -P "$work" "$base/$f" "$base/hashes.sha256"
  # hashes.sha256 是 UTF-16、CRLF，文件名前带 *。
  (cd "$work" && iconv -f UTF-16 -t UTF-8 hashes.sha256 | tr -d '\r' | grep " \*$f\$" | sed 's/ \*/  /' | sha256sum -c -)
  rm -rf "$TOOLS/pwsh" && mkdir "$TOOLS/pwsh" && tar xzf "$work/$f" -C "$TOOLS/pwsh" && chmod +x "$TOOLS/pwsh/pwsh"
fi
# tar 以 root 解压时保留压缩包里的属主（Node 的是 uid 1000，即这台机器的桌面账号），统一改回 root。
chown -R root:root "$TOOLS"
chmod -R go-w "$TOOLS"

step "GitLab Runner"
base=https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest
wget -q -P "$work" "$base/binaries/gitlab-runner-linux-amd64" "$base/release.sha256"
want=$(awk '$2 ~ /^\*?binaries\/gitlab-runner-linux-amd64$/ {print $1}' "$work/release.sha256")
[ -n "$want" ] || { echo "无法获取 GitLab Runner 的 SHA-256 校验值" >&2; exit 1; }
echo "$want  $work/gitlab-runner-linux-amd64" | sha256sum -c -
install -m 0755 "$work/gitlab-runner-linux-amd64" /usr/local/bin/gitlab-runner

step "作业用户 $RUNNER_USER"
id "$RUNNER_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$RUNNER_USER"
# 不给 sudo；别人的主目录对它关闭（Ubuntu 默认 750，这里再确认一遍）。
for h in /home/*; do [ "$h" = "/home/$RUNNER_USER" ] || chmod o-rwx "$h"; done

step "注册 Runner"
config=/etc/gitlab-runner/config.toml
if [ -f "$config" ] && grep -q "^\[\[runners\]\]" "$config"; then
  echo "已注册过（$config），跳过注册"
else
  read -rsp "粘贴 Runner 令牌 glrt-…：" token; echo
  case "$token" in glrt-*) ;; *) echo "令牌应以 glrt- 开头" >&2; exit 1 ;; esac
  # gitlab-runner 从 CI_SERVER_TOKEN 读 --token：环境变量不出现在进程列表里（审计 2026-11-24 L21）。
  CI_SERVER_TOKEN="$token" gitlab-runner register --non-interactive --url "$GITLAB_URL" \
    --name "$(hostname)-linux-check" --executor shell --shell bash \
    --builds-dir "/home/$RUNNER_USER/builds" --cache-dir "/home/$RUNNER_USER/cache" \
    --env "PATH=$TOOLS/node/bin:$TOOLS/pwsh:/usr/local/bin:/usr/bin:/bin"
  unset token
fi
chmod 600 "$config"

step "启动服务"
gitlab-runner uninstall >/dev/null 2>&1 || true
gitlab-runner install --user "$RUNNER_USER" --working-directory "/home/$RUNNER_USER" --config "$config"
systemctl enable --now gitlab-runner
systemctl restart gitlab-runner
gitlab-runner verify --config "$config"

# Ubuntu 的 bash_logout 会清屏，shell 执行器的作业因此报错。
rm -f "/home/$RUNNER_USER/.bash_logout"

step "完成"
echo "工具链：$TOOLS；作业目录：/home/$RUNNER_USER/builds"
echo "确认 GitLab 上这台 Runner 的标签是 tokenworks,dev,linux-dev，且没有 linux、windows 标签。"
