#!/usr/bin/env bash
# 在负责人的 Mac 上生成签名配置（学校登录配置等），输出待上传到 bootstrap 服务器的静态文件。
# 只生成文件，不上传；私钥不离开本机。
#
#   TOKENWORKS_CLIENT_ID=<client-id> [CONTENT_CHANNEL=stable] tools/release/sign-content.sh <输出目录>
#
# 渠道默认取 content/plan.json（development，内测版读取）；正式版（X.Y.Z）读取 stable，用 CONTENT_CHANNEL=stable 另签一份。
# 私钥在登录钥匙串（账户 tokenworks、服务 tokenworks-content-signing-key，存 PKCS#8 DER 的 base64），经管道交给签名程序，不落盘；
# 导入办法见 docs/DEPLOY-RUNBOOK.md §6.2。CONTENT_SIGNING_KEY=<文件> 可临时改用文件（只用于测试或迁移前）。
# 每次发布前先提高 content/plan.json 中的 revision（配置内容变了时同时提高 configuration.revision）：已发布的修订号不可复用。
# 清单有效期 365 天（tools/release/sign-content.mjs）：到期前用更高的修订号重签一次续期；过期只挡住新装和还没拿到这个修订号的客户端。
# 两个渠道共用一个修订号序列（客户端的防回退下限不分渠道）：stable 与 development 都从 plan.json 取同一个递增值，不要各编各的。
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
# 签名由本仓的 tools/release/sign-content.mjs 完成（清单带有效期，地址限定学校域名，见审计 2026-11-24 L1、L2）；
# 机构配置的结构校验仍借用 0.2.109 的 EduWork 核心（dsh-host/user-config.mjs）：默认从本仓库取 core.lock.json 锁定的那个提交
# （即标签 eduwork-core-0.2.109）的 dsh-host/ 等到临时目录，不再需要另外检出 EduWork；CORE_ROOT 可指向别的检出。
output=${1:?用法：TOKENWORKS_CLIENT_ID=… tools/release/sign-content.sh <输出目录>}
key=${CONTENT_SIGNING_KEY:-}
keychain_item=tokenworks-content-signing-key
id=${TOKENWORKS_CLIENT_ID:?缺少 TOKENWORKS_CLIENT_ID}
[[ $id =~ ^[A-Za-z0-9._-]+$ ]] || { echo "客户端 ID 含非法字符" >&2; exit 1; }
if [[ -n $key ]]; then
  [[ -f $key ]] || { echo "找不到私钥 $key" >&2; exit 1; }
else
  security find-generic-password -a tokenworks -s "$keychain_item" >/dev/null 2>&1 \
    || { echo "钥匙串里没有 $keychain_item：按 docs/DEPLOY-RUNBOOK.md §6.2 导入，或临时用 CONTENT_SIGNING_KEY=<文件>" >&2; exit 1; }
fi
[[ ! -e $output ]] || { echo "输出目录必须不存在：$output" >&2; exit 1; }

# 客户端 ID 不进仓库：在临时目录中替换占位符后签名。
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [[ -n ${CORE_ROOT:-} ]]; then core=$CORE_ROOT
else
  core=$work/core
  commit=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$here/core.lock.json")
  git -C "$here" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$here" fetch -q origin tag eduwork-core-0.2.109 \
    || { echo "本仓库里没有核心提交 $commit：git fetch origin tag eduwork-core-0.2.109" >&2; exit 1; }
  # user-config.mjs 只引用这两处（媒体配置的校验在 media-openai 插件里），都是纯 JS、无第三方依赖。
  mkdir "$core" && git -C "$here" archive "$commit" dsh-host dsh-plugins/media-openai/lib | tar -x -C "$core"
fi
[[ -f $core/dsh-host/user-config.mjs ]] || { echo "找不到 $core/dsh-host/user-config.mjs" >&2; exit 1; }
channel=${CONTENT_CHANNEL:-}
[[ -z $channel || $channel == stable || $channel == development ]] || { echo "渠道只能是 stable 或 development" >&2; exit 1; }
python3 - "$here/content/plan.json" "$work/plan.json" "$channel" <<'PY'
import json, sys
plan = json.load(open(sys.argv[1]))
if sys.argv[3]: plan['channel'] = sys.argv[3]
json.dump(plan, open(sys.argv[2], 'w'), indent=2)
PY
sed "s/replace-with-tokenworks-client-id/$id/g" "$here/content/configuration.json" > "$work/configuration.json"
grep -q 'replace-with-' "$work/configuration.json" && { echo "配置中仍有占位符" >&2; exit 1; }

# migrateFrom 只给客户端启动迁移用，签名工具按普通配置解析、不接受该字段；签名只需要配置源地址与公钥。
python3 - "$here/edition/publisher/publisher-bootstrap.json" "$work/publisher-bootstrap.json" <<'PY'
import json, sys
config = json.load(open(sys.argv[1]))
config.pop('migrateFrom', None)
json.dump(config, open(sys.argv[2], 'w'), indent=2)
PY

sign() { node "$here/tools/release/sign-content.mjs" --core "$core" --config "$work/publisher-bootstrap.json" --plan "$work/plan.json" --key "$1" --output "$output"; }
if [[ -n $key ]]; then sign "$key"
else security find-generic-password -a tokenworks -s "$keychain_item" -w | sign -
fi
echo
echo "已生成：$output"
find "$output" -type f | sed "s|^$output/|  |"
echo
echo "发布：把 bundles/ 与 <渠道>/latest.json 复制到 tokenworks-updates 仓库的 content/v2/ 下（0.2.104 起的配置源；content/ 顶层是旧源，留给旧版本），提交并推送 main；服务器 1 分钟内同步（先内容包、后清单）。"
