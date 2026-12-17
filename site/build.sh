#!/usr/bin/env bash
# 生成发布页的派生内容：复制随包使用教程到 guide/（网站副本加回首页的顶栏），把正式版发布说明生成到 releases/。
# 改了教程（edition/plugins/tokenworks-guide/guide）或发布说明（docs/releases）后运行，再提交并部署 site/tokenworks/。
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/site/build-site-guide.mjs
node tools/site/build-site-releases.mjs
