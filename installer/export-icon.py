#!/usr/bin/env python3
# Собирает из installer/icon-master.png все файлы, которые едут в программу:
#   installer/icon.png           — иконка окна/трея (читается в рантайме)
#   installer/icon.ico           — многослойная 16..256 (ярлык, панель задач)
#   installer/installerSidebar.bmp — левая панель мастера установки (164x314)
#   src/assets/icon.png          — логотип внутри интерфейса (страница «О программе»)
#   src/favicon.png              — значок вкладки (src/index.html), 256
#   src/favicon-32.png           — тот же значок, 32
#   public/favicon.png           — копия в корень сборки, 32
#   assets/icon.png              — фирменный файл в корне репозитория, 256
#
# Боковая панель рисуется программно: тот же тёмный фон, что у плитки,
# по центру иконка, снизу подпись «Zapret Hub». NSIS требует BMP и размер
# ровно 164x314 — иначе панель обрежется или растянется.
from PIL import Image, ImageDraw, ImageFont

MASTER = 'installer/icon-master.png'
master = Image.open(MASTER).convert('RGBA')

# --- icon.png и src/assets/icon.png (256) ----------------------------------
png = master.resize((256, 256), Image.LANCZOS)
png.save('installer/icon.png')
png.save('src/assets/icon.png')

# --- значки вкладки и фирменный файл: из того же мастера ---------------------
png.save('src/favicon.png')
png.save('assets/icon.png')
small = master.resize((32, 32), Image.LANCZOS)
small.save('src/favicon-32.png')
small.save('public/favicon.png')

# --- icon.ico: слои 16, 24, 32, 48, 64, 128, 256 ---------------------------
sizes = [(n, n) for n in (16, 24, 32, 48, 64, 128, 256)]
png.save('installer/icon.ico', format='ICO', sizes=sizes)

# --- installerSidebar.bmp (164x314, 24bpp) ----------------------------------
W, H = 164, 314
side = Image.new('RGB', (W, H))
# вертикальный градиент #22252c -> #1b1d22 — тот же, что в плитке
for y in range(H):
    t = y / H
    c = tuple(round(a + (b - a) * t) for a, b in zip((0x22, 0x25, 0x2C), (0x1B, 0x1D, 0x22)))
    ImageDraw.Draw(side).line([(0, y), (W, y)], fill=c)
# иконка по центру чуть выше середины
icon_size = 96
ic = png.resize((icon_size, icon_size), Image.LANCZOS)
side.paste(ic, ((W - icon_size) // 2, 72), ic)
# подпись
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 17)
except OSError:
    font = ImageFont.load_default()
d = ImageDraw.Draw(side)
text = 'Zapret Hub'
tw = d.textlength(text, font=font)
d.text(((W - tw) / 2, 72 + icon_size + 14), text, font=font, fill=(235, 235, 238))
side.save('installer/installerSidebar.bmp')

print('icon.png 256x256')
print('icon.ico слои:', ' '.join(str(n[0]) for n in sizes))
print('installerSidebar.bmp', side.size, side.mode)
