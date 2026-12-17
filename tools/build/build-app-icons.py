#!/usr/bin/env python3
"""生成词元工坊的全部应用图标，写入 edition/brand/。

图形（方向 A「方块 T」）由本文件的几何定义生成 SVG，再栅格化：五个圆角方块拼成的 T，
横梁三块亮蓝，竖干上段科大蓝 #034ea1，最下一块青色（新生成的词元）。64 像素及以下间隙相对加宽，避免糊成一团。

macOS（Apple 应用图标模板）：
  1024 画布，主体为居中 824×824 的连续曲率圆角方形（超椭圆），下方投影；icon.icns 含 16–512 及 @2x。
  icon-1024.png / icon-blue-1024.png / dock-*-1024.png 与 .icns 的 1024 相同。
  tray-black.png 为菜单栏模板图：纯黑 + 透明，32×32（@2x，即 16pt）。
Windows：icon.ico 与 icon-{16..512}.png 为满幅白底圆角方形；tray-white.png 供深色任务栏。
icon.svg：1024 浅色主图标（矢量）。
layers/：Icon Composer 分层素材（1024 画布、无底板）：beam 横梁、stem 竖干上段、token 最后一块；底板由 Icon Composer 填充。
应用内：登录页与「设置 → 关于」用透明底方块 T（写入 tokenworks-bootstrap/src/product-mark.png，打包界面时以 data URL 内联）；
mark.png 同为透明底方块 T，供发行配置的 logoResource（窗口图标等）。

依赖 Pillow、numpy 与 resvg-py（pip install pillow numpy resvg-py）；.icns 由 macOS 的 iconutil 生成。
用法：python3 tools/build/build-app-icons.py，然后 node tools/build/build-client-bundles.mjs 重建 bootstrap 界面产物
"""
import io
import math
import re
import subprocess
import tempfile
from pathlib import Path

import resvg_py
from PIL import Image

BRAND = Path('edition/brand')

BLUE = '#0b5bc6'        # 横梁
USTC_BLUE = '#034ea1'   # 竖干上段
CYAN = '#1ec8ec'        # 最后一块


def squircle(cx, cy, half, n=5.0, steps=360):
    """Apple 风格连续曲率圆角方形（|x|^n + |y|^n <= 1）的路径。"""
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        pts.append(f'{cx + half * abs(c) ** (2 / n) * math.copysign(1, c):.2f},'
                   f'{cy + half * abs(s) ** (2 / n) * math.copysign(1, s):.2f}')
    return 'M' + ' L'.join(pts) + ' Z'


def tiles(cx, top, s, g):
    """方块 T：左上角在 (cx - 宽/2, top)，方块边长 s、间隙 g。"""
    x0 = cx - (3 * s + 2 * g) / 2
    cells = [(0, 0, BLUE), (1, 0, BLUE), (2, 0, BLUE), (1, 1, USTC_BLUE), (1, 2, CYAN)]
    return ''.join(f'<rect x="{x0 + c * (s + g):.2f}" y="{top + r * (s + g):.2f}" width="{s:.2f}" height="{s:.2f}" '
                   f'rx="{s * 0.22:.2f}" fill="{fill}"/>' for c, r, fill in cells)


def glyph(cx, cy, body, small):
    """在主体（边长 body、中心 cx,cy）内居中排布方块 T；小尺寸间隙相对加宽。"""
    s, g = (body * 150 / 824, body * 26 / 824) if small else (body * 154 / 824, body * 22 / 824)
    tw = 3 * s + 2 * g
    return tiles(cx, cy - tw / 2, s, g)


def plate_svg(size, body, small, shadow):
    """白色连续曲率圆角主体（由白到极浅蓝灰的竖向渐变）加图形。"""
    c = size / 2
    drop = (f'<filter id="d" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="{size * 0.012:.2f}" '
            f'stdDeviation="{size * 0.014:.2f}" flood-color="#0a1e46" flood-opacity="0.3"/></filter>') if shadow else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}"><defs>'
            '<linearGradient id="p" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/>'
            f'<stop offset="1" stop-color="#eaf1fb"/></linearGradient>{drop}</defs>'
            f'<path d="{squircle(c, c, body / 2)}" fill="url(#p)"{" filter=\"url(#d)\"" if shadow else ""}/>'
            f'{glyph(c, c, body, small)}</svg>')


def layers():
    """Icon Composer 分层素材：与 icon-1024 的方块 T 同位置，每层一种颜色。"""
    s, g, cx = 154, 22, 512
    x0 = cx - (3 * s + 2 * g) / 2; top = 512 - (3 * s + 2 * g) / 2
    rect = lambda c, r: f'<rect x="{x0 + c * (s + g):.2f}" y="{top + r * (s + g):.2f}" width="{s}" height="{s}" rx="{s * 0.22:.2f}"/>'
    groups = {'beam': (BLUE, [(0, 0), (1, 0), (2, 0)]), 'stem': (USTC_BLUE, [(1, 1)]), 'token': (CYAN, [(1, 2)])}
    folder = BRAND / 'layers'
    folder.mkdir(exist_ok=True)
    for name, (fill, cells) in groups.items():
        (folder / f'{name}.svg').write_text(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><g fill="{fill}">'
            + ''.join(rect(c, r) for c, r in cells) + '</g></svg>\n', 'utf8')


def render(svg, size):
    return Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg, width=size, height=size)))).convert('RGBA')


def mac_icon(size):
    """按 1024 模板等比缩放：主体 824/1024。"""
    return render(plate_svg(1024, 824, size <= 64, size >= 64), size)


def windows_icon(size):
    return render(plate_svg(1024, 1024, size <= 64, False), size)


def transparent(size, small):
    """透明底方块 T，裁到图形边界，供应用内标志与托盘使用。"""
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">'
           f'{glyph(512, 512, 1024 * 0.9, small)}</svg>')
    image = render(svg, 1024)
    image = image.crop(image.getbbox())
    image.thumbnail((size, size), Image.LANCZOS)
    return image


def mono(size, color):
    """单色模板：方块 T 的形状，统一着色。"""
    alpha = transparent(size, True).getchannel('A')
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    layer = Image.new('RGBA', alpha.size, color + (255,))
    layer.putalpha(alpha)
    out.alpha_composite(layer, ((size - alpha.width) // 2, (size - alpha.height) // 2))
    return out


def main():
    mac1024 = mac_icon(1024)
    for name in ('icon-1024.png', 'icon-blue-1024.png', 'dock-blue-1024.png', 'dock-red-1024.png'):
        mac1024.save(BRAND / name)
    layers()
    (BRAND / 'icon.svg').write_text(plate_svg(1024, 824, False, True) + '\n', 'utf8')

    with tempfile.TemporaryDirectory() as work:
        iconset = Path(work) / 'icon.iconset'
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            mac_icon(size).save(iconset / f'icon_{size}x{size}.png')
            mac_icon(size * 2).save(iconset / f'icon_{size}x{size}@2x.png')
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(BRAND / 'icon.icns')], check=True)

    for size in (16, 20, 24, 32, 48, 64, 128, 256, 512):
        windows_icon(size).save(BRAND / f'icon-{size}.png')
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    windows_icon(256).save(BRAND / 'icon.ico', sizes=[(s, s) for s in ico_sizes],
                           append_images=[windows_icon(s) for s in ico_sizes[:-1]])

    transparent(256, False).save(BRAND / 'mark.png', optimize=True)
    # 登录页与「关于」页的标志：写成 bootstrap 界面源码旁的图片（打包时以 data URL 内联），按图形实际宽高写入 <img> 尺寸。
    # 之后运行 node tools/build/build-client-bundles.mjs 重建 lib/client.js 并一起提交。
    full = transparent(320, False)
    full.save('edition/plugins/tokenworks-bootstrap/src/product-mark.png', 'PNG', optimize=True)
    client = Path('edition/plugins/tokenworks-bootstrap/src/client.ts')
    text = client.read_text('utf8')
    ratio = full.width / full.height
    for height in (120, 96):
        text, count = re.subn(rf"width: \d+, height: {height}, style", f"width: {round(height * ratio)}, height: {height}, style", text)
        if count != 1: raise SystemExit(f'client.ts 中高 {height} 的标志尺寸未找到')
    client.write_text(text, 'utf8')

    mono(32, (0, 0, 0)).save(BRAND / 'tray-black.png')
    mono(36, (255, 255, 255)).save(BRAND / 'tray-white.png')
    print(f'应用图标已写入 {BRAND}')


if __name__ == '__main__':
    main()
