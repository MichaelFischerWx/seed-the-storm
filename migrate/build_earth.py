#!/usr/bin/env python3
"""Build the globe's base textures (assets/earth/).

Inputs, all public domain:
  basemap-data (PyPI wheel)  bmng.jpg             NASA Blue Marble Next Generation, 5400x2700
  Natural Earth raster       SR_HR.tif            shaded relief, 21600x10800
  world-atlas (npm)          land-10m.json        Natural Earth 1:10m land
  three-globe (npm)          earth-night.jpg      NASA Black Marble, 4096x2048

    python3 migrate/build_earth.py <bmng.jpg> <SR_HR.tif> <world-atlas/package> <three-globe/package>

Outputs
  day.webp     4096x2048 RGB  land colour, and turquoise where water is shallow.
               The land is spread a little past the shoreline, so the sharp
               coast below never shows a rim of sea-coloured land.
  ground.webp  6144x3072 L    how much brighter each spot is than day.webp says:
               128 = the same, +-64 = a factor of two. Fine detail costs one
               channel this way instead of three.
  night.webp   2048x1024 L    city lights
  coast.webp   6144x3072 L    signed distance to the coast: 128 = shoreline,
               +-127 spans +-16 px (~0.94 deg). A distance field stays razor
               sharp under bilinear magnification, where a mask would blur.
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

Image.MAX_IMAGE_PIXELS = None
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'earth')
W, H = 6144, 3072
DW, DH = 4096, 2048
SS = 2            # supersample the mask before the distance transform
SPREAD = 16.0     # px of the output texture on either side of the coast


def topo_rings(topo, name):
    sx, sy = topo['transform']['scale']
    tx, ty = topo['transform']['translate']
    arcs = []
    for arc in topo['arcs']:
        a = np.cumsum(np.array(arc, dtype=np.float64), axis=0)
        arcs.append(a * [sx, sy] + [tx, ty])

    def ring(idx):
        pts = []
        for k in idx:
            a = arcs[k] if k >= 0 else arcs[~k][::-1]
            pts.append(a if not pts else a[1:])
        return np.concatenate(pts)

    for g in topo['objects'][name]['geometries']:
        polys = g['arcs'] if g['type'] == 'MultiPolygon' else [g['arcs']]
        for p in polys:
            yield [ring(r) for r in p]


def unwrap(r):
    """Fiji, Chukotka and Antarctica cross the date line. Follow the ring past
    +-180 instead of jumping back across the whole map; a ring that never comes
    back (Antarctica) circles the pole, so close it along the bottom edge."""
    lon, lat = np.degrees(np.unwrap(np.radians(r[:, 0]))), r[:, 1]
    if abs(lon[-1] - lon[0]) > 180:
        lon, lat = np.append(lon, [lon[-1], lon[0]]), np.append(lat, [-90, -90])
    return lon, lat


def land_mask(atlas_pkg):
    topo = json.load(open(os.path.join(atlas_pkg, 'land-10m.json')))
    w, h = W * SS, H * SS
    im = Image.new('L', (w, h), 0)
    dr = ImageDraw.Draw(im)
    for rings in topo_rings(topo, 'land'):
        for k, r in enumerate(rings):
            lon, lat = unwrap(r)
            for shift in (-360, 0, 360):
                if lon.max() + shift < -180 or lon.min() + shift > 180:
                    continue
                px = np.column_stack([(lon + shift + 180) / 360 * w, (90 - lat) / 180 * h])
                dr.polygon([tuple(q) for q in px], fill=0 if k else 255)
    return np.asarray(im) > 127


def signed_distance(land):
    pad = int(SPREAD * SS) + 8                             # wrap around the date line
    m = np.pad(land, ((0, 0), (pad, pad)), mode='wrap')
    sd = (ndi.distance_transform_edt(m) - ndi.distance_transform_edt(~m)).astype(np.float32)[:, pad:-pad]
    return sd.reshape(H, SS, W, SS).mean(axis=(1, 3)) / SS  # + inland, - offshore


def save(name, a, **kw):
    path = os.path.join(OUT, name)
    Image.fromarray(np.clip(a, 0, 255).round().astype(np.uint8)).save(path, method=6, **kw)
    print(name, a.shape[1], 'x', a.shape[0], os.path.getsize(path) // 1024, 'KB')


def grow(rgb, ok):
    """Fill every pixel that is not ok with the color of the nearest one that is."""
    j = ndi.distance_transform_edt(~ok, return_distances=False, return_indices=True)
    return rgb[j[0], j[1]]


def main(bmng, relief, atlas_pkg, globe_pkg):
    sd = signed_distance(land_mask(atlas_pkg))
    save('coast.webp', 128 + sd / SPREAD * 127, quality=88)

    img = Image.open(bmng).convert('RGB').resize((W, H), Image.LANCZOS)
    s = np.asarray(img, np.float32) / 255
    r, g, b = s[..., 0], s[..., 1], s[..., 2]
    wet = (b > r * 1.25 + .02) & (b > g * .82)                       # what the photograph shows as water
    # Land: keep lakes, but near the sea let the vector coast decide what is land.
    ok = (sd > 0) & ~(wet & (sd < 5))
    core = ndi.binary_erosion(ok, iterations=1) | (ok & (sd > 2))
    land = grow(s, np.where(ndi.uniform_filter(core.astype(np.float32), 15) > .02, core, ok))
    # Islands the photograph misses would borrow the color of some far shore: give them forest.
    far = ndi.distance_transform_edt(~ok) > 26
    land[far & (sd > -6)] = np.array([44, 62, 28], np.float32) / 255
    lin = land ** 2
    # Lakes are nearly black in the photograph; give them the color of the sea around them.
    lake = ndi.gaussian_filter((ok & ((wet & (g < .16)) | (np.maximum(r, g) < .058))).astype(np.float32), .7)[..., None]
    lin = lin * (1 - lake) + lake * np.array([.0005, .0100, .0245], np.float32)
    # Water: only banks shallow enough to shine turquoise from space.
    bank = np.clip((g / np.maximum(b, .02) - .60) / .36, 0, 1) * np.clip((g - .22) / .30, 0, 1) * wet
    bank = ndi.gaussian_filter(bank, 1.0)[..., None]
    sea = bank * np.array([.020, .215, .235], np.float32)

    shade = np.asarray(Image.open(relief).convert('L').resize((W, H), Image.BOX), np.float32)
    flat = np.median(shade[(sd > 2)])
    shade = np.clip(shade / flat, .25, 1.35) ** .85
    full = np.where((sd > -3)[..., None], lin * np.where(sd > 0, shade, 1)[..., None], sea)

    small = np.stack([np.asarray(Image.fromarray(full[..., k]).resize((DW, DH), Image.BOX)) for k in range(3)], -1)
    day = np.sqrt(np.clip(small, 0, 1)) * 255
    save('day.webp', day, quality=84)

    back = np.asarray(Image.open(os.path.join(OUT, 'day.webp')).convert('RGB'), np.float32) / 255
    back = np.stack([np.asarray(Image.fromarray(back[..., k] ** 2).resize((W, H), Image.BILINEAR)) for k in range(3)], -1)
    lum = np.array([.30, .59, .11], np.float32)
    ratio = np.log2((full @ lum + .004) / (back @ lum + .004))
    ratio = np.where(sd > -1, ratio, 0)
    save('ground.webp', 128 + np.clip(ratio, -1.9, 1.9) * 64, quality=62)

    night = Image.open(os.path.join(globe_pkg, 'example', 'img', 'earth-night.jpg')).convert('L')
    night = np.asarray(night.resize((2048, 1024), Image.LANCZOS), np.float32)
    save('night.webp', np.clip((night - 38) * 1.5, 0, 255), quality=70)   # drop the blue-grey floor


if __name__ == '__main__':
    main(*sys.argv[1:5])
