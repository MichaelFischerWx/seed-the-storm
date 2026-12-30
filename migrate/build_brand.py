#!/usr/bin/env python3
"""App icons, cut from a square picture of a storm drawn by the game.

    python migrate/build_brand.py storm.png

Writes assets/icon-512.png, icon-180.png and icon-64.png. The picture used was
Globe.snapshot() of plate 9 at 135 kt. assets/og-image.png is a screenshot of
the home screen at 1200 x 630.
"""
import os
import sys
from PIL import Image, ImageDraw, ImageEnhance

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets')


def icon(src, size, crop, corner):
    n = src.width
    c = n * (1 - crop) / 2
    im = src.crop((round(c), round(c), round(n - c), round(n - c))).resize((size * 4, size * 4), Image.LANCZOS)
    im = ImageEnhance.Contrast(im).enhance(1.12).convert('RGBA')
    if corner:
        mask = Image.new('L', im.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], im.width * corner, fill=255)
        im.putalpha(mask)
    im = im.resize((size, size), Image.LANCZOS)
    (im if corner else im.convert('RGB')).save(os.path.join(OUT, f'icon-{size}.png'), optimize=True)


if __name__ == '__main__':
    pic = Image.open(sys.argv[1]).convert('RGB')
    icon(pic, 512, 1.0, 0)      # phones round the corners themselves
    icon(pic, 180, 1.0, 0)
    icon(pic, 64, 0.86, 0.2)    # closer in, so it reads in a browser tab
