#!/usr/bin/env python3
# Рисуем иконку Zapret Hub в фирменном стиле: тёмная скруглённая плитка +
# белый глиф «молния, переходящая в три радио-волны». Всё вектором (PIL),
# без нейросетей — контур остаётся резким на 16 и 24 пикселях.
import math
from PIL import Image, ImageDraw, ImageFilter, ImageChops

S = 1024

def gradient(size, top=(0x22,0x25,0x2C), bottom=(0x1B,0x1D,0x22)):
    col = Image.new('RGB', (1, 256))
    for i in range(256):
        t = i / 255
        col.putpixel((0, i), tuple(round(top[c] + (bottom[c]-top[c])*t) for c in range(3)))
    return col.resize((size, size))

def rounded_tile(size, radius_ratio=0.234):
    r = int(size * radius_ratio)
    tile = Image.new('RGBA', (size, size), (0,0,0,0))
    shadow = Image.new('RGBA', (size, size), (0,0,0,0))
    d = ImageDraw.Draw(shadow)
    off = int(size * 0.012)
    d.rounded_rectangle([0, off, size, size+off], radius=r, fill=(0,0,0,120))
    shadow = shadow.filter(ImageFilter.GaussianBlur(size*0.018))
    tile.alpha_composite(shadow)
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0,0,size,size], radius=r, fill=255)
    tile.paste(gradient(size).convert('RGBA'), (0,0), mask)
    edge = Image.new('RGBA', (size, size), (0,0,0,0))
    ImageDraw.Draw(edge).rounded_rectangle([0,0,size-1,size-1], radius=r,
        outline=(255,255,255,26), width=max(2, size//340))
    tile.alpha_composite(edge.filter(ImageFilter.GaussianBlur(size*0.002)))
    return tile

def draw_glyph(canvas, cx, cy, s, color=(250,250,252,255)):
    d = ImageDraw.Draw(canvas)
    x0, y0 = cx - 0.34*s, cy - 0.52*s
    bolt = [
        (x0+0.30*s, y0+0.00*s), (x0+0.02*s, y0+0.58*s), (x0+0.20*s, y0+0.58*s),
        (x0+0.06*s, y0+1.04*s), (x0+0.52*s, y0+0.40*s), (x0+0.31*s, y0+0.40*s),
    ]
    ox, oy = x0+0.30*s, y0+0.58*s
    a1, a2 = -40, 40
    w = max(3, int(0.070*s))
    for rr in (0.30, 0.47, 0.64):
        R = rr*s
        arc = Image.new('L', canvas.size, 0)
        ad = ImageDraw.Draw(arc)
        ad.arc([ox-R, oy-R, ox+R, oy+R], start=a1, end=a2, fill=255, width=w)
        ang = math.radians(a2)
        px, py = ox+R*math.cos(ang), oy+R*math.sin(ang)
        dr = 0.052*s
        ad.ellipse([px-dr, py-dr, px+dr, py+dr], fill=255)
        boltmask = Image.new('L', canvas.size, 0)
        ImageDraw.Draw(boltmask).polygon(bolt, fill=255)
        grow = int(0.045*s)
        boltmask = boltmask.filter(ImageFilter.MaxFilter(grow*2+1))
        arc = ImageChops.subtract(arc, boltmask)
        canvas.paste(Image.new('RGBA', canvas.size, color), (0,0), arc)
    d.polygon(bolt, fill=color)

def make_master(size=1024):
    big = Image.new('RGBA', (S, S), (0,0,0,0))
    ts = int(S*0.92)
    big.alpha_composite(rounded_tile(ts), ((S-ts)//2, (S-ts)//2))
    # Дуги читаются издалека, на 16px превращаются в кашу: делаем их толще
    # и жирнее точки, молнию чуть крупнее — как на фирменной иконке.
    draw_glyph(big, S//2 - int(S*0.02), S//2 + int(S*0.01), S*0.46)
    return big.resize((size, size), Image.LANCZOS)

master = make_master(1024)
master.save('installer/icon-master.png')
row = Image.new('RGBA', (64+48+32+24+16+5*8, 72), (40,40,44,255))
x = 8
for n in (64, 48, 32, 24, 16):
    row.alpha_composite(master.resize((n,n), Image.LANCZOS), (x, (64-n)//2+4))
    x += n+8
row.save('installer/icon-sizes-preview.png')
print('готово')
