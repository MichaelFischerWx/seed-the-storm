#!/usr/bin/env python3
"""Build the sharp regional land tiles for close-ups (assets/earth/).

Inputs, fetched when missing and kept in $LAND_CACHE (default: a temp folder):
  ESA WorldCover Sentinel-2 yearly composite 2021 (CC BY 4.0), one file per 1-degree cell
  ESA WorldCover land classes 2021                (CC BY 4.0), one file per 3-degree cell
      Contains modified Copernicus Sentinel data (2021) processed by the ESA WorldCover consortium.
      Only the smallest overview (1/750 degree) of each is read, about 3 MB of a 700 MB file.
  Natural Earth SR_HR.tif (public domain), the shaded relief that build_earth.py uses
and day.webp, ground.webp, coast.webp from build_earth.py, which set the tone.

    pip install numpy scipy pillow rasterio
    python3 migrate/build_land.py [region ...]          (default: all regions)

Outputs, for each region (north up, equirectangular inside its box)
  <name>.webp    RGB  land colour, sqrt(linear) * 255, relief included: the same thing as
                 (day/255)^2 * 2^((ground/255 - .502) * 4) of the world picture, and equal
                 to it once both are blurred to about 50 km, so one can fade into the other.
                 The land is spread past the shoreline: the coast below cuts it.
  <name>_c.webp  L    signed distance to the sea coast: 128 = shoreline,
                 +-127 spans +-16 px of the tile, + on land.
                 Lakes and rivers are not coast; they are painted in the colour picture.
  land.json      {name: {box: [west, south, east, north], size: [w, h]}}
"""
import concurrent.futures as cf
import json
import os
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

Image.MAX_IMAGE_PIXELS = None
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'earth')
CACHE = os.environ.get('LAND_CACHE') or os.path.join(tempfile.gettempdir(), 'land_cache')

REGIONS = {                      # west, south, east, north; w, h; webp quality
    'gulf': ((-100, 18, -77, 38), (2048, 1780), 91),
    'atl':  ((-100, 5, -56, 46), (2048, 1908), 93),
    'epac': ((-120, 5, -80, 36), (2048, 1588), 94),
    'wpac': ((104, 0, 147, 46), (1916, 2048), 94),
    'nio':  ((48, 3, 102, 32), (2048, 1100), 93),
}
SPREAD = 16                      # px of the tile on either side of the coast
PAD = 24                         # px computed around the tile, so its edges know what lies beyond
SS = 2                           # supersampling of the coast
TONE = .22                       # degrees, sigma of the blur (FWHM ~55 km) at which tile and world agree
HAZE = np.array([.012, .016, .013], np.float32)          # what thin air adds to every Sentinel-2 pixel
CONTRAST = 1.15                  # a little more local contrast, as strong as the world picture's at 10-50 km
WATER = np.array([.004, .016, .040], np.float32)         # lakes and rivers
LUM = np.array([.30, .59, .11], np.float32)

S2 = 'https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/'
WC = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com/'
RELIEF = 'https://naturalearth.s3.amazonaws.com/10m_raster/SR_HR.zip'
N = 750                          # px per degree of the smallest overview
CELL = 250                       # px per degree kept of the colour


# ---------------------------------------------------------------- download

def cell_name(lat, lon):
    return f"{'N' if lat >= 0 else 'S'}{abs(lat):02d}{'E' if lon >= 0 else 'W'}{abs(lon):03d}"


def listing(base, prefix):
    keys, token = [], None
    while True:
        url = base + '?list-type=2&prefix=' + prefix
        if token:
            url += '&continuation-token=' + urllib.parse.quote(token, safe='')
        xml = urllib.request.urlopen(url, timeout=60).read().decode()
        keys += re.findall(r'<Key>([^<]+)</Key>', xml)
        m = re.search(r'<NextContinuationToken>([^<]+)<', xml)
        if not m:
            return keys
        token = m[1]


def available():
    """Names of the cells that exist: (classes, colour). All-ocean cells do not."""
    path = os.path.join(CACHE, 'list.txt')
    if not os.path.exists(path):
        keys = listing(WC, 'v200/2021/map/')
        with cf.ThreadPoolExecutor(16) as ex:
            for part in ex.map(lambda lat: listing(S2, f'rgbnir/2021/N{lat:02d}/'), range(46)):
                keys += part
        store(path, lambda p: open(p, 'w').write('\n'.join(keys)))
    text = open(path).read()
    return (set(re.findall(r'_([NS]\d\d[EW]\d{3})_Map', text)),
            set(re.findall(r'_([NS]\d\d[EW]\d{3})_S2RGBNIR', text)))


def store(path, write):
    """Write beside the target first: an interrupted run must not leave half a file."""
    tmp = path + '.part' + os.path.splitext(path)[1]
    write(tmp)
    os.replace(tmp, path)


def overview(url, shape):
    import rasterio
    for k in range(5):
        try:
            with rasterio.open('/vsicurl/' + url, overview_level=3) as d:
                a = d.read()
            if a.shape != shape:
                raise ValueError(f'{url}: {a.shape}')
            return a
        except rasterio.errors.RasterioIOError:
            if k == 4:
                raise
            time.sleep(1 + 2 * k)


def fetch_classes(key):
    path = os.path.join(CACHE, 'map', cell_name(*key) + '.npy')
    if not os.path.exists(path):
        a = overview(f'{WC}v200/2021/map/ESA_WorldCover_10m_2021_v200_{cell_name(*key)}_Map.tif', (1, 3 * N, 3 * N))
        store(path, lambda p: np.save(p, a[0]))


def classes(lat, lon):
    """Land classes of a 1-degree cell, or None in the open ocean."""
    lat3, lon3 = lat // 3 * 3, lon // 3 * 3
    path = os.path.join(CACHE, 'map', cell_name(lat3, lon3) + '.npy')
    if not os.path.exists(path):
        return None
    r, c = (lat3 + 2 - lat) * N, (lon - lon3) * N
    return np.load(path, mmap_mode='r')[r:r + N, c:c + N]


def is_land(m):
    return (m != 0) & (m != 80)                          # 0 = open sea, 80 = permanent water


def fetch_colour(key):
    """R, G, B, NIR (reflectance * 10000) averaged 3x3 over land pixels only, so that
    no shore is darkened by water; fifth layer = 16 * samples used + samples of land."""
    name = cell_name(*key)
    path = os.path.join(CACHE, 's2', name + '.npy')
    if os.path.exists(path):
        return
    land = is_land(classes(*key))
    a = overview(f'{S2}rgbnir/2021/{name[:3]}/ESA_WorldCover_10m_2021_v200_{name}_S2RGBNIR.tif', (4, N, N))
    q = N // CELL
    count = lambda z: z.reshape(CELL, q, CELL, q).sum((1, 3))
    use = (land & (a[:3] > 0).all(0)).astype(np.float32)
    n = count(use)
    out = np.zeros((5, CELL, CELL), np.uint16)
    for b in range(4):
        out[b] = np.round(count(a[b] * use) / np.maximum(n, 1))
    out[4] = n * 16 + count(land.astype(np.float32))
    store(path, lambda p: np.save(p, out))


def download(box):
    os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_INGESTED_BYTES_AT_OPEN='32768',
                      GDAL_HTTP_MAX_RETRY='6', GDAL_HTTP_RETRY_DELAY='1')
    for d in ('map', 's2'):
        os.makedirs(os.path.join(CACHE, d), exist_ok=True)
    have_map, have_s2 = available()
    w, s, e, n = box
    around = {(a // 3 * 3, o // 3 * 3) for a in range(s - 1, n + 1) for o in range(w - 1, e + 1)}
    inside = [(a, o) for a in range(s, n) for o in range(w, e)]
    with cf.ThreadPoolExecutor(30) as ex:                # mostly waiting for the network
        list(ex.map(fetch_classes, [k for k in sorted(around) if cell_name(*k) in have_map]))
        cells = [k for k in inside if cell_name(*k) in have_s2 and classes(*k) is not None and is_land(classes(*k)).any()]
        list(ex.map(fetch_colour, cells))
    print(f'  {len(cells)} cells')
    tif = os.path.join(CACHE, 'SR_HR.tif')
    if not os.path.exists(tif):
        z, _ = urllib.request.urlretrieve(RELIEF, os.path.join(CACHE, 'SR_HR.zip'))
        store(tif, lambda p: open(p, 'wb').write(zipfile.ZipFile(z).read('SR_HR.tif')))


# ---------------------------------------------------------------- resampling

def resize(a, size, box, how):
    """Resample the part `box` (left, top, right, bottom; px of a) to size (w, h)."""
    return np.asarray(Image.fromarray(a).resize(size, how, box=box))


def world(name, box, size, how=Image.BILINEAR, grey=True):
    """A piece of a whole-world picture, as the shader sees it."""
    im = Image.open(name)
    k = im.width / 360
    w, s, e, n = box
    b = ((w + 180) * k, (90 - n) * k, (e + 180) * k, (90 - s) * k)
    x, y = max(int(b[0]) - 4, 0), max(int(b[1]) - 4, 0)
    a = np.asarray(im.crop((x, y, min(int(b[2]) + 5, im.width), min(int(b[3]) + 5, im.height))), np.float32)
    b = (b[0] - x, b[1] - y, b[2] - x, b[3] - y)
    if a.ndim == 2:
        return resize(a, size, b, how)
    if grey:                                              # a grey webp opens as RGB
        return resize(a[..., 1].copy(), size, b, how)
    return np.stack([resize(a[..., i].copy(), size, b, how) for i in range(a.shape[2])], -1)


def land_fraction(box, outer, size):
    """Share of land in every pixel of the supersampled, padded tile."""
    w, s, e, n = box
    w, s, e, n = w - 1, s - 1, e + 1, n + 1
    h = N // 2
    m = np.zeros(((n - s) * h, (e - w) * h), np.uint8)
    for lat in range(s, n):
        for lon in range(w, e):
            c = classes(lat, lon)
            if c is not None:
                y, x = (n - 1 - lat) * h, (lon - w) * h
                m[y:y + h, x:x + h] = is_land(c).reshape(h, 2, h, 2).sum((1, 3)) * 63
    b = ((outer[0] - w) * h, (n - outer[3]) * h, (outer[2] - w) * h, (n - outer[1]) * h)
    return resize(m, size, b, Image.BOX).astype(np.float32) / 252


def colour(box, outer, size):
    """Sentinel-2 land colour on the padded tile (linear), and where there is any."""
    w, s, e, n = box
    b = ((outer[0] - w) * CELL, (n - outer[3]) * CELL, (outer[2] - w) * CELL, (n - outer[1]) * CELL)
    p = int(np.ceil(max(-b[0], -b[1]))) + 1               # the cells end at the box; pad with "nothing"
    b = tuple(v + p for v in b)
    shape = ((n - s) * CELL + 2 * p, (e - w) * CELL + 2 * p)
    cells = {}
    for lat in range(s, n):
        for lon in range(w, e):
            path = os.path.join(CACHE, 's2', cell_name(lat, lon) + '.npy')
            if os.path.exists(path):
                cells[(n - 1 - lat) * CELL + p, (lon - w) * CELL + p] = np.load(path, mmap_mode='r')
    layers = []
    for k in range(4):
        m = np.zeros(shape, np.float32)
        for (y, x), a in cells.items():
            c = (a[4] >> 4).astype(np.float32)
            m[y:y + CELL, x:x + CELL] = c if k == 3 else c * a[k] / 1e4
        layers.append(resize(m, size, b, Image.BOX))
    return np.stack(layers[:3], -1) / np.maximum(layers[3], 1e-6)[..., None], layers[3] / 9


# ---------------------------------------------------------------- coast

def disk(r):
    y, x = np.mgrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r + r


def drop_small(mask, area):
    lab, _ = ndi.label(mask, np.ones((3, 3)))
    size = np.bincount(lab.ravel())
    size[0] = area
    return mask & (size[lab] >= area)


def find_sea(frac, old, px_km):
    """Water that belongs to the sea. Start far offshore of the old coast (`old`, its signed
    distance), follow every water at least 5 px wide, and hop through narrow inlets (up to
    ~12 km, twice) into the lagoons and sounds behind them; not up the rivers."""
    # Barrier islands and spits thinner than a pixel stand out from the water beside them.
    thin = frac - ndi.grey_opening(frac, (5, 5)) > .28
    water = (frac < .5) & ~thin
    wide = ndi.binary_erosion(water, disk(2), border_value=1)
    lab, count = ndi.label(wide, np.ones((3, 3)))
    ids = np.arange(count + 1)
    share = ndi.mean(old < 0, lab, ids)                   # part of each water that was sea before
    sea = np.isin(lab, np.union1d(np.unique(lab[wide & (old < -7)]), ids[np.nan_to_num(share) > .6])) & wide
    some = frac < .85
    for _ in range(2):
        near = ndi.binary_dilation(sea, np.ones((3, 3)), iterations=int(round(12 / px_km)) + 2, mask=some | sea)
        sea = np.isin(lab, np.setdiff1d(np.unique(lab[near & wide]), [0]))
    sea = ndi.binary_dilation(sea, disk(1), iterations=4, mask=water)
    sea = drop_small(sea, 24)
    return ~drop_small(~sea, 2 * SS * SS)                 # islands under 2 px of the tile are noise


def signed_distance(land):
    """In pixels of the tile, + inland, measured from the edge between two pixels."""
    d = ndi.distance_transform_edt(land) - ndi.distance_transform_edt(~land)
    return half((d - np.where(land, .5, -.5)).astype(np.float32)) / SS


def half(a):
    h, w = a.shape
    return a.reshape(h // SS, SS, w // SS, SS).mean((1, 3))


# ---------------------------------------------------------------- colour

def blur(a, sigma):
    if a.ndim == 3:
        return np.stack([blur(a[..., k], sigma) for k in range(a.shape[2])], -1)
    f = int(sigma // 4)
    if f < 2:
        return ndi.gaussian_filter(a, sigma, mode='constant', truncate=3)
    h, w = a.shape                                        # wide blurs: on a reduced copy
    small = (-(-w // f), -(-h // f))
    reach = (0, 0, small[0] * f, small[1] * f)
    b = resize(np.pad(a, ((0, reach[3] - h), (0, reach[2] - w))), small, reach, Image.BOX)
    b = ndi.gaussian_filter(b, sigma / f, mode='constant', truncate=3)
    return resize(b, (w, h), (0, 0, w / f, h / f), Image.BICUBIC)


def clouds(s2, n, box, h):
    """Clouds that survived a whole year of images: white, slightly blue, far brighter than
    their surroundings. Farther north the same description would fit snow, so look no farther."""
    ppd = h / (box[3] - box[1])
    lat = box[3] - (np.arange(len(s2)) + .5 - PAD) / ppd
    r, b = s2[..., 0], s2[..., 2]
    usual = spread(s2[..., 2:], (n > .12).astype(np.float32), .15 * ppd)[..., 0]
    hit = (n > .12) & (b > .085) & (b > r * .97) & (b > usual * 1.7) & (lat < 26)[:, None]
    return ndi.binary_dilation(hit, disk(2))


def spread(a, weight, sigma):
    """Mean of a around every pixel, from pixels with weight only; where there are none
    within reach, ask a wider and wider neighbourhood."""
    out = np.zeros_like(a)
    left = np.ones(weight.shape, np.float32)
    while True:
        n = blur(weight, sigma)
        last = sigma > max(weight.shape) / 3
        k = left * (1 if last else np.clip(n / .06, 0, 1))
        out += np.maximum(blur(a * weight[..., None], sigma), 0) / np.maximum(n, 1e-9)[..., None] * k[..., None]
        left = left - k
        if last or left.max() <= 0:
            return out
        sigma *= 2.2


def relief(outer, size):
    """Shading as in build_earth.py, from the full 1/60 degree picture."""
    a = world(os.path.join(CACHE, 'SR_HR.tif'), outer, size, Image.BICUBIC)
    return np.clip(a / 205, .25, 1.35) ** .85             # 205 = flat ground


def build(name):
    box, (w, h), quality = REGIONS[name]
    t0 = time.time()
    print(name, w, 'x', h)
    download(box)
    ppd = w / (box[2] - box[0])                           # px per degree
    px_km = 111.2 / ppd
    d = PAD / ppd
    outer = (box[0] - d, box[1] - PAD * (box[3] - box[1]) / h, box[2] + d, box[3] + PAD * (box[3] - box[1]) / h)
    size = (w + 2 * PAD, h + 2 * PAD)
    size2 = (size[0] * SS, size[1] * SS)

    # Coast
    frac = land_fraction(box, outer, size2)
    old2 = (world(os.path.join(OUT, 'coast.webp'), outer, size2) - 128) / 127 * 16
    sea = find_sea(frac, old2, px_km / SS)
    sd = signed_distance(~sea)

    # The world picture on the same grid
    old = (world(os.path.join(OUT, 'coast.webp'), outer, size) - 128) / 127 * 16
    ref = (world(os.path.join(OUT, 'day.webp'), outer, size, grey=False) / 255) ** 2
    ref *= 2 ** ((world(os.path.join(OUT, 'ground.webp'), outer, size) / 255 - .502) * 4)[..., None]
    odd = ref[..., 2] > ref[..., 0] * 1.4 + .002          # its lakes, and shallows it took for land
    odd |= (ref[..., 2] > ref[..., 0] * .95) & (old < 3)

    # Lakes and rivers: water that is not sea. The last pixel before the sea is always partly
    # water; leave that out, or every shore would get a dark rim.
    lake = half((1 - frac) * ~sea) * np.clip((sd - 1) / 1.5, 0, 1)

    # Land: Sentinel-2 without its haze, lit by the same relief as the world picture
    s2, n = colour(box, outer, size)
    lin = np.maximum(s2 - HAZE, .0015)
    shade = relief(outer, size)
    lin = lin * np.where(sd > 0, shade, 1)[..., None]
    cloudy = clouds(s2, n, box, h)
    ok = (n > .12) & (sd > 0) & ~cloudy

    # Tone: make the mean color of every ~50 km equal to that of the world picture
    both = (ok & (old > .4) & (lake < .15) & ~odd).astype(np.float32)
    goal = spread(ref, both, TONE * ppd)
    mean = np.maximum(spread(lin, both, TONE * ppd), 1e-4)
    lin = mean * (lin / mean) ** CONTRAST
    for _ in range(3):
        gain = goal / np.maximum(spread(lin, both, TONE * ppd), 1e-4)
        mid = np.median(gain[both > 0], 0)
        lin = lin * np.clip(gain, mid / 2.6, mid * 2.6)

    # What the composite lacks altogether comes from the world picture; small gaps close below
    cut = lambda a: a[PAD:-PAD, PAD:-PAD]
    hole = np.zeros_like(ok)
    cut(hole)[:] = cut((sd > 0) & (lake < .5) & (ndi.distance_transform_edt(~ok) > 6))
    lin[hole] = ref[hole]
    ok |= hole
    print(f'  repaired: {cut(cloudy & (sd > 0)).sum()} px of cloud, {hole.sum()} px without data')

    # Past the shore, and under lakes, carry the land color on, softer the farther out
    full = spread(lin, ok.astype(np.float32), .8)
    lin = np.where(ok[..., None], lin, full)
    lin = lin * (1 - lake[..., None]) + WATER * lake[..., None]

    save(name + '.webp', np.sqrt(np.clip(cut(lin), 0, 1)) * 255, quality=quality)
    save(name + '_c.webp', 128 + np.clip(cut(sd) / SPREAD, -1, 1) * 127, quality=88)
    path = os.path.join(OUT, 'land.json')
    index = json.load(open(path)) if os.path.exists(path) else {}
    index[name] = {'box': list(box), 'size': [w, h]}
    with open(path, 'w') as f:
        f.write('{\n' + ',\n'.join(f' "{k}": {json.dumps(index[k])}' for k in REGIONS if k in index) + '\n}\n')
    print(f'  {time.time() - t0:.0f} s')


def save(name, a, **kw):
    path = os.path.join(OUT, name)
    Image.fromarray(np.clip(a, 0, 255).round().astype(np.uint8)).save(path, method=6, **kw)
    print(' ', name, a.shape[1], 'x', a.shape[0], os.path.getsize(path) // 1024, 'KB')


if __name__ == '__main__':
    for region in sys.argv[1:] or REGIONS:
        build(region)
