#!/usr/bin/env python3
"""Build the globe's base textures (assets/earth/).

Inputs come from two npm packages (both redistribute public-domain data):
  three-globe  example/img/earth-blue-marble.jpg  NASA Blue Marble, 4096x2048
               example/img/earth-night.jpg        NASA Black Marble, 4096x2048
  world-atlas  land-10m.json                      Natural Earth 1:10m land

    npm pack three-globe world-atlas      # then untar both
    python3 migrate/build_earth.py <three-globe/package> <world-atlas/package>

Outputs
  day.webp    4096x2048 RGB   Blue Marble
  night.webp  2048x1024 L     city lights
  coast.png   4096x2048 L     signed distance to the coast: 128 = shoreline,
              +-127 spans +-12 px (~1.05 deg). A distance field stays razor
              sharp under bilinear magnification, where a mask would blur.
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'earth')
W, H = 4096, 2048
SS = 2            # supersample the mask before the distance transform
SPREAD = 12.0     # px of the output texture on either side of the coast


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


def edt_1d_sq(f):
    """Felzenszwalb lower-envelope transform along the last axis (vectorised
    over rows by brute force inside a +-R window: we only need short range)."""
    R = int(SPREAD * SS) + 2
    best = f.copy()
    for d in range(1, R + 1):
        for s in (d, -d):
            best = np.minimum(best, np.roll(f, s, axis=-1) + d * d)
    return best


def distance(mask):
    big = 1e6
    f = np.where(mask, 0.0, big).astype(np.float32)
    f = edt_1d_sq(f)
    f = edt_1d_sq(f.T).T
    return np.sqrt(f)


def main(globe_pkg, atlas_pkg):
    os.makedirs(OUT, exist_ok=True)
    img = os.path.join(globe_pkg, 'example', 'img')
    day = Image.open(os.path.join(img, 'earth-blue-marble.jpg')).convert('RGB')
    day.save(os.path.join(OUT, 'day.webp'), quality=82, method=6)
    night = Image.open(os.path.join(img, 'earth-night.jpg')).convert('L')
    night = np.asarray(night.resize((2048, 1024), Image.LANCZOS), np.float32)
    night = np.clip((night - 38) * 1.5, 0, 255).astype(np.uint8)     # drop the blue-grey floor
    Image.fromarray(night).save(os.path.join(OUT, 'night.webp'), quality=70, method=6)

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
    land = np.asarray(im) > 127
    sd = (distance(~land) - distance(land)) / SS          # + inland, - offshore
    sd = sd.reshape(H, SS, W, SS).mean(axis=(1, 3))
    enc = np.clip(128 + sd / SPREAD * 127, 0, 255).round().astype(np.uint8)
    enc[:13], enc[-13:] = enc[13], enc[-14]               # the transform wraps pole to pole
    Image.fromarray(enc).save(os.path.join(OUT, 'coast.png'), optimize=True)
    for f in sorted(os.listdir(OUT)):
        print(f, os.path.getsize(os.path.join(OUT, f)) // 1024, 'KB')


if __name__ == '__main__':
    main(*sys.argv[1:3])
