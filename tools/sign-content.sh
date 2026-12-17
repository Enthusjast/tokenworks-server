#!/usr/bin/env bash
# 转发：本脚本 2026-12 搬到 tools/release/sign-content.sh（tools 按用途分目录，审计 1215 第 4-3 节）。
# 只为负责人按旧路径手动签名配置保留（tokenworks-updates 的 README 也写着旧路径）。
# 删除条件：tokenworks-updates 的 README 改成新路径，且负责人用新路径签过一次之后。
exec bash "$(dirname "$0")/release/sign-content.sh" "$@"
