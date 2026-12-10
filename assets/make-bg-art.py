# Фоновый арт окна: пиксельный спутник, звёздное поле со сверкающей звездой,
# дуга Земли снизу — всё тает байеровским дизерингом в фон.
#
# Арт прибивается к правому нижнему углу области контента (см. app-shell.tsx),
# поэтому высота ровно под самое низкое окно (минимум 640): на высоких окнах
# сверху просто остаётся чистый фон, на самых низких не режется ничего важного.
#
# Пишет src/assets/bg-space.png — его и подхватывает интерфейс.
from PIL import Image, ImageDraw, ImageChops
import random

BG = (10, 10, 12)          # --background: 240 10% 3.9%
INK1 = (30, 31, 40)
INK2 = (46, 48, 62)
INK3 = (68, 71, 88)
INK4 = (102, 106, 126)
INK5 = (150, 153, 170)
BOLT = (190, 192, 205)     # почти белый, как primary

BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]

CELL = 4                   # экранных пикселей в клетке
AW, AH = 140, 160          # сетка: 560x640 — под самое низкое окно (мин. 640)


def dither_mask(w, h, value_fn):
    """Байеровский дизеринг 4x4: value_fn(x,y) -> 0..1, где больше — там чернила."""
    mask = Image.new('1', (w, h))
    px = mask.load()
    for y in range(h):
        for x in range(w):
            v = value_fn(x, y)
            t = (BAYER[y % 4][x % 4] + 0.5) / 16
            px[x, y] = 1 if v > t else 0
    return mask


def fade_right(w, h, cx=0.76, cy=0.5, power=1.6):
    """Интенсивность: максимум у правого края, затухание влево и к краям."""
    def fn(x, y):
        dx = max(0.0, (x / w - (cx - 0.55)) / 0.75)
        dy = 1.0 - abs(y / h - cy) * 1.4
        return max(0.0, min(1.0, dx * max(0.0, dy))) ** power
    return fn


def faded_layer(draw_fn, fade_fn):
    """Слой RGBA, растворённый дизерингом: где маска 0 — клетка прозрачная."""
    layer = Image.new('RGBA', (AW, AH), (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(layer))
    mask = dither_mask(AW, AH, fade_fn).convert('L')
    layer.putalpha(ImageChops.darker(layer.split()[3], mask))
    return layer


CX, CY = 100, 78           # сердце спутника


def objects(d):
    # корпус и крылья-панели
    d.rectangle([CX - 5, CY - 5, CX + 5, CY + 5], fill=INK4)
    d.rectangle([CX - 26, CY - 4, CX - 8, CY + 4], fill=INK2)
    d.rectangle([CX + 8, CY - 4, CX + 26, CY + 4], fill=INK2)
    for px in range(CX - 22, CX - 8, 6):
        d.line([(px, CY - 4), (px, CY + 4)], fill=INK1)
    for px in range(CX + 12, CX + 26, 6):
        d.line([(px, CY - 4), (px, CY + 4)], fill=INK1)
    d.line([(CX, CY + 5), (CX, CY + 12)], fill=INK3)
    d.point([(CX, CY + 14)], fill=INK5)
    # земля дугой снизу
    d.arc([CX - 130, 118, CX + 130, 348], start=180, end=360, fill=INK3, width=3)
    d.arc([CX - 130, 126, CX + 130, 356], start=180, end=360, fill=INK1, width=2)


# Звёздное поле — отдельным слоем с мягким затуханием: звёзды гаснут медленнее
# самого спутника, иначе поле пропадало раньше него. Сид фиксирован: поле
# стабильно от сборки к сборке.
rng = random.Random(20261209)
STARS = []
for _ in range(60):
    sx = rng.randrange(6, AW - 4)
    sy = rng.randrange(6, AH - 6)
    # звёздам не место ближе 12 клеток к спутнику: иначе сольются в кашу
    if abs(sx - CX) < 14 and abs(sy - CY) < 12:
        continue
    bright = rng.random()
    ink = INK2 if bright < 0.45 else INK3 if bright < 0.75 else INK4 if bright < 0.93 else INK5
    STARS.append((sx, sy, ink, bright > 0.86))


def starfield(d):
    for sx, sy, ink, big in STARS:
        d.point([(sx, sy)], fill=ink)
        if big:  # крупная звезда — крестик из двух клеток
            d.point([(sx + 1, sy)], fill=ink)
    # Сверкающая звезда: яркое сердце и лучи-крест с затуханием.
    sx, sy = 54, 28
    for i, ink in enumerate((INK5, INK4, INK3)):
        arm = 6 - i * 2
        d.line([(sx, sy - arm), (sx, sy + arm)], fill=ink)
        d.line([(sx - arm, sy), (sx + arm, sy)], fill=ink)
    d.point([(sx, sy), (sx + 1, sy), (sx, sy + 1), (sx + 1, sy + 1)], fill=BOLT)


def main():
    base_fade = fade_right(AW, AH, cx=0.76, cy=0.48)
    star_fade = lambda x, y: min(1.0, 0.3 + base_fade(x, y))
    art = Image.new('RGBA', (AW, AH), BG + (255,))
    art.alpha_composite(faded_layer(starfield, star_fade))
    art.alpha_composite(faded_layer(objects, base_fade))
    out = art.convert('RGB').resize((AW * CELL, AH * CELL), Image.NEAREST)
    out.save('src/assets/bg-space.png')
    print('bg-space.png', out.size)


if __name__ == '__main__':
    main()
