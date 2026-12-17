#!/usr/bin/env python3
"""Validate deployed artifact route preservation before any sync mutation."""
import re
import sys
from pathlib import Path


def read_mapping(path):
    entries = {}
    opened = closed = False
    for raw in Path(path).read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line == "map $uri $tokenworks_update_redirect {" and not opened:
            opened = True
            continue
        if line == "}" and opened and not closed:
            closed = True
            continue
        if not opened or closed:
            raise ValueError("更新跳转表结构无效")
        if line == 'default "";':
            continue
        # runtime：无头 Runtime 的包路径（tools/release/runtime-update-source.mjs），与 update-map.mjs、两个同步脚本的格式一致。
        match = re.fullmatch(r"(/claude/tokenworks-updates/(?:desktop/nightly|mobile|runtime/(?:development|stable)|(?:desktop/)?(?:development|stable))/[0-9A-Za-z.-]+/[0-9A-Za-z._-]+) (https://pan\.ustc\.edu\.cn/seafile/seafhttp/f/[0-9a-f]+/);", line)
        if not match or match[1] in entries:
            raise ValueError("更新跳转行无效或路径重复")
        entries[match[1]] = match[2]
    if not opened or not closed:
        raise ValueError("更新跳转表缺少 map 边界")
    return entries


DOWNLOAD_ROUTES = {
    "/claude/tokenworks-updates/stable/download/TokenWorks-macos-arm64.dmg",
    "/claude/tokenworks-updates/stable/download/TokenWorks-windows-x64-setup.exe",
    "/claude/tokenworks-updates/stable/download/TokenWorks-linux-x64.AppImage",
    # 每夜构建版的三个固定入口（tools/release/update-map.mjs nightlyDownloadRoutes），每次发布都改指到最新安装包。
    "/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-mac-arm64.dmg",
    "/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-win-x64.exe",
    "/claude/tokenworks-updates/desktop/nightly/download/TokenWorks-Nightly-linux-x86_64.AppImage",
    # 手机 Android 安装包的固定入口（https://tokenworks.ustc.edu.cn/mobile/android.apk，2026-12-11），每次发布改指到最新安装包。
    "/claude/tokenworks-updates/mobile/download/TokenWorks-Mobile-android.apk",
}


def validate(candidate, previous):
    new = read_mapping(candidate)
    old = read_mapping(previous) if Path(previous).exists() else {}
    for route, link in old.items():
        if route not in new:
            raise ValueError(f"已发布下载路径不能删除：{route}")
        if new[route] != link and route not in DOWNLOAD_ROUTES:
            raise ValueError(f"已发布下载路径不能改指向：{route}")


if __name__ == "__main__":
    try:
        validate(*sys.argv[1:])
    except (ValueError, OSError, TypeError) as error:
        raise SystemExit(str(error))
