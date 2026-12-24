#!/usr/bin/env python3
"""
LEGENDS brand images: the install icons and the in-app logo, all made from one picture,
legends/brand/legends-logo-source.png (square; the reaper, wolf, cats and ravens over the
LEGENDS / STAY LEGENDARY wordmark).

Run from the repository root:   python3 legends/brand/make-icons.py
Needs Pillow:                   pip install pillow

It writes:

  At the site root: the install icons. manifest.json and index.html list them, and sw.js
  pre-caches them (bump its CACHE_VERSION when they change, so installed apps fetch them again).
    icon-512.png, icon-192.png, apple-touch-icon.png
        The whole picture, edge to edge. iOS rounds the corners itself.
    icon-512-maskable.png, icon-192-maskable.png
        The whole picture, shrunk into the maskable safe zone (the middle circle, 80% across)
        on a blurred copy of itself. Then the circle, squircle or rounded square that an
        Android launcher cuts never touches the LEGENDS letters.
    favicon-16x16.png, favicon-32x32.png, favicon.ico (16, 32 and 48)
        The crowned "L" emblem from the reaper's chest. At tab-icon size the whole picture is
        an unreadable blue square, and the emblem still reads as a crowned L.

  In legends/brand/: the in-app logo (logo() and logoArt() in legends/js/ui/icons.js).
    logo-256.webp, logo-512.webp      The whole picture, on the sign-in and other brand screens.
    emblem-64.webp, emblem-128.webp   The emblem, beside the LEGENDS wordmark in the top bar,
                                      the desktop menu and the Control Center.
    status-96.png                     The crowned "L" as a plain white shape: what Android puts in
                                      the status bar for a notification (sw.js). Android only uses
                                      which parts are filled, so the picture itself would be a square.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SOURCE = os.path.join(HERE, 'legends-logo-source.png')

# The crowned "L" emblem in the source picture, as fractions of its width and height
# (left, top, right, bottom). For the 1254 px picture: x 625-811, y 435-621.
EMBLEM = (625 / 1254, 435 / 1254, 811 / 1254, 621 / 1254)

# How much of a maskable icon the picture fills. The LEGENDS letters reach 0.565 of the
# picture's width from its centre (corner of the L and of the S), so at 0.70 they stay inside
# the safe-zone circle, whose radius is 0.40 of the icon.
MASKABLE_SCALE = 0.70


def fit(im, size, sharpen=True):
    """Shrink to size x size with Lanczos; a light unsharp mask keeps small icons crisp."""
    out = im.resize((size, size), Image.LANCZOS)
    if sharpen and size <= 256:
        out = out.filter(ImageFilter.UnsharpMask(radius=0.8, percent=45, threshold=3))
    return out


def maskable(src, size):
    """The picture inside the safe zone, on a darkened, blurred copy of itself."""
    back = src.resize((size, size), Image.LANCZOS).filter(ImageFilter.GaussianBlur(size * 0.045))
    back = ImageEnhance.Brightness(back).enhance(0.62)
    inner = round(size * MASKABLE_SCALE)
    art = fit(src, inner)
    # Feathered edge, so the picture melts into its backdrop instead of sitting in a box.
    mask = Image.new('L', (inner, inner), 0)
    pad = inner * 0.035
    ImageDraw.Draw(mask).rounded_rectangle([pad, pad, inner - pad, inner - pad], radius=inner * 0.16, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(inner * 0.03))
    off = (size - inner) // 2
    back.paste(art, (off, off), mask)
    return back


def emblem(src):
    w, h = src.size
    l, t, r, b = EMBLEM
    return src.crop((round(l * w), round(t * h), round(r * w), round(b * h)))


# The crowned "L" of the emblem in simple shapes, on a 96 x 96 grid.
CROWN = [(8, 21), (23, 31), (29, 11), (39, 26), (48, 2), (57, 26), (67, 11), (73, 31), (88, 21), (80, 46), (48, 40), (16, 46)]
LETTER = [(29, 49), (52, 49), (46, 55), (46, 83), (63, 83), (71, 71), (69, 94), (29, 94), (34, 88), (34, 55)]


def status_mark(size=96, finer=8):
    """White on nothing; drawn larger and shrunk, so its edges are smooth."""
    mask = Image.new('L', (size * finer, size * finer), 0)
    d = ImageDraw.Draw(mask)
    k = size * finer / 96
    for shape in (CROWN, LETTER):
        d.polygon([(x * k, y * k) for x, y in shape], fill=255)
    out = Image.new('RGBA', (size, size), (255, 255, 255, 0))
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def save_png(im, name, palette=False):
    """palette: 256 colours with dithering, which looks the same at icon size and is under half
    the bytes. sw.js downloads these icons for every visitor whenever its cache version changes."""
    path = os.path.join(ROOT, name)
    if palette:
        im = im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)
    im.save(path, 'PNG', optimize=True)
    return path


def save_webp(im, name, quality):
    path = os.path.join(HERE, name)
    im.save(path, 'WEBP', quality=quality, method=6)
    return path


def main():
    if not os.path.exists(SOURCE):
        sys.exit(f'Missing {SOURCE}')
    src = Image.open(SOURCE).convert('RGB')
    if src.width != src.height:
        sys.exit(f'The source picture must be square, not {src.width}x{src.height}')
    mark = emblem(src)

    written = [
        save_png(fit(src, 512), 'icon-512.png', palette=True),
        save_png(fit(src, 192), 'icon-192.png', palette=True),
        save_png(fit(src, 180), 'apple-touch-icon.png', palette=True),
        save_png(maskable(src, 512), 'icon-512-maskable.png', palette=True),
        save_png(maskable(src, 192), 'icon-192-maskable.png', palette=True),
        save_png(fit(mark, 32), 'favicon-32x32.png'),
        save_png(fit(mark, 16), 'favicon-16x16.png'),
        save_webp(fit(src, 512, sharpen=False), 'logo-512.webp', 84),
        save_webp(fit(src, 256), 'logo-256.webp', 84),
        save_webp(fit(mark, 128, sharpen=False), 'emblem-128.webp', 90),
        save_webp(fit(mark, 64), 'emblem-64.webp', 90),
        save_png(status_mark(), os.path.join('legends', 'brand', 'status-96.png')),
    ]
    ico = os.path.join(ROOT, 'favicon.ico')
    # Each size shrunk from the emblem itself, not from the 48 px copy.
    fit(mark, 48).save(ico, 'ICO', sizes=[(16, 16), (32, 32), (48, 48)], append_images=[fit(mark, 32), fit(mark, 16)])
    written.append(ico)
    for p in written:
        print(f'{os.path.relpath(p, ROOT):32} {os.path.getsize(p):>8,} bytes')


if __name__ == '__main__':
    main()
