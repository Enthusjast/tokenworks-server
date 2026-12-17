#!/usr/bin/env bash
# 在 git.ustc.edu.cn 创建标签对应的 Release，安装包以外部链接（如科大云盘直链）附上，不上传文件。
#
#   ci/create-release.sh <标签> <说明.md> "<文件名>=<链接>" ...
#
# 令牌：CI 用受保护变量 GITLAB_TOKEN；本机从钥匙串读取
# （security add-generic-password -a tokenworks -s git.ustc.edu.cn-release -w）。
set -euo pipefail
tag=${1:?用法：create-release.sh <标签> <说明.md> "<文件名>=<链接>" ...}
notes=${2:?缺少说明文件}
shift 2
(( $# > 0 )) || { echo '至少需要一个发布附件链接' >&2; exit 1; }
api=${CI_API_V4_URL:-https://git.ustc.edu.cn/api/v4}
project=${CI_PROJECT_ID:-wangfeng%2Ftokenworks}
token=${GITLAB_TOKEN:-$(security find-generic-password -a tokenworks -s git.ustc.edu.cn-release -w)}

body=$(python3 - "$tag" "$notes" "$@" <<'PY'
import json, sys
tag, notes, *links = sys.argv[1:]
if not links:
    sys.exit('至少需要一个发布附件链接')
assets = []
for item in links:
    name, _, url = item.partition('=')
    if not name or not url.startswith('https://'): sys.exit(f'链接格式应为 文件名=https://…：{item}')
    assets.append({'name': name, 'url': url, 'link_type': 'package'})
print(json.dumps({'name': '词元工坊 ' + tag.removeprefix('v'), 'tag_name': tag,
                  'description': open(notes, encoding='utf-8').read(), 'assets': {'links': assets}}))
PY
)
# The token goes in through a pipe, never on the command line (visible in ps).
printf 'PRIVATE-TOKEN: %s\n' "$token" | curl -fsS -H @- -H 'Content-Type: application/json' -X POST --data "$body" "$api/projects/$project/releases" >/dev/null
echo "完成：https://git.ustc.edu.cn/wangfeng/tokenworks/-/releases/${tag}"
