#!/usr/bin/env python3
"""主页分享图：左边文字，右边桌面截图上叠一台手机。

    python3 tools/site/make-og.py   （需要 Pillow）

输入：site/og-src/desktop.png（桌面截图）、site/tokenworks/img/mobile/01-chat-formula.jpg（手机截图，
来自 tokenworks-mobile 的 apps/ios/Tools/store-screenshots，演示数据）。输出：site/tokenworks/og.png，1200×630。
字体用 macOS 自带的冬青黑体（Hiragino Sans GB）。
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SITE = Path(__file__).resolve().parents[2] / 'site'
W, H = 1200, 630
FONT = '/System/Library/Fonts/Hiragino Sans GB.ttc'


def rounded(img, radius):
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, *img.size), radius, fill=255)
    out = img.convert('RGBA')
    out.putalpha(mask)
    return out


def shadow(size, radius, blur, alpha):
    pad = blur * 3
    layer = Image.new('RGBA', (size[0] + pad * 2, size[1] + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle((pad, pad, pad + size[0], pad + size[1]), radius, fill=(0, 0, 0, alpha))
    return layer.filter(ImageFilter.GaussianBlur(blur)), pad


def glow(canvas, center, radius, color):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    x, y = center
    ImageDraw.Draw(layer).ellipse((x - radius, y - radius, x + radius, y + radius), fill=color)
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(radius * 0.6)))


canvas = Image.new('RGBA', (W, H), (5, 7, 13, 255))
glow(canvas, (160, 80), 260, (61, 139, 255, 90))
glow(canvas, (900, 560), 300, (139, 123, 255, 70))
glow(canvas, (620, 300), 220, (34, 211, 238, 50))

# 桌面截图
desktop = Image.open(SITE / 'og-src/desktop.png').convert('RGB')
dw = 660
desktop = desktop.resize((dw, round(desktop.height * dw / desktop.width)), Image.LANCZOS)
dx, dy = 470, 128
sh, pad = shadow(desktop.size, 14, 24, 150)
canvas.alpha_composite(sh, (dx - pad, dy - pad + 12))
canvas.alpha_composite(rounded(desktop, 14), (dx, dy))

# 手机：截图放进圆角黑框
phone = Image.open(SITE / 'tokenworks/img/mobile/01-chat-formula.jpg').convert('RGB')
ph = 470
phone = phone.resize((round(phone.width * ph / phone.height), ph), Image.LANCZOS)
bezel = 9
frame = Image.new('RGBA', (phone.width + bezel * 2, phone.height + bezel * 2), (0, 0, 0, 0))
ImageDraw.Draw(frame).rounded_rectangle((0, 0, *frame.size), 40, fill=(16, 18, 24, 255), outline=(70, 78, 98, 255), width=2)
frame.alpha_composite(rounded(phone, 32), (bezel, bezel))
px, py = W - frame.width - 44, H - frame.height - 34
sh, pad = shadow(frame.size, 40, 22, 190)
canvas.alpha_composite(sh, (px - pad - 6, py - pad + 14))
canvas.alpha_composite(frame, (px, py))

# 文字
draw = ImageDraw.Draw(canvas)
icon = Image.open(SITE / 'tokenworks/icon.png').convert('RGBA').resize((64, 64), Image.LANCZOS)
canvas.alpha_composite(icon, (60, 128))
draw.text((60, 214), '词元工坊', font=ImageFont.truetype(FONT, 64, index=1), fill=(238, 242, 255))
draw.text((62, 294), 'USTC TokenWorks', font=ImageFont.truetype(FONT, 24, index=0), fill=(151, 163, 189))
draw.text((60, 360), '科大师生的 AI 工作台', font=ImageFont.truetype(FONT, 28, index=1), fill=(207, 224, 255))
small = ImageFont.truetype(FONT, 20, index=0)
draw.text((60, 410), '统一身份认证登录，使用学校模型', font=small, fill=(151, 163, 189))

# 「电脑 · 手机 Beta」胶囊
label = ImageFont.truetype(FONT, 20, index=1)
x, y = 60, 470
for text, beta in (('电脑', False), ('手机', True)):
    tw = draw.textlength(text, font=label) + (54 if beta else 0)
    draw.rounded_rectangle((x, y, x + tw + 32, y + 40), 20, fill=(20, 30, 60, 255), outline=(90, 140, 220, 255), width=1)
    draw.text((x + 16, y + 8), text, font=label, fill=(238, 242, 255))
    if beta:
        bx = x + 16 + draw.textlength(text, font=label) + 8
        draw.rounded_rectangle((bx, y + 9, bx + 46, y + 31), 11, fill=(34, 211, 238, 255))
        draw.text((bx + 7, y + 10), 'Beta', font=ImageFont.truetype(FONT, 15, index=1), fill=(4, 18, 31))
    x += tw + 32 + 12

canvas.convert('RGB').save(SITE / 'tokenworks/og.png', optimize=True)
print('wrote', SITE / 'tokenworks/og.png')
