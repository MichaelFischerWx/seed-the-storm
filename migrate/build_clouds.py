#!/usr/bin/env python3
"""Build the cloud imagery the renderer is made of (assets/clouds/, js/gfx/plates.js).

Everything comes from NOAA's GOES-16, 17 and 18 archives, which are in the public
domain and open to anyone on Amazon S3 (noaa-goes16 and so on, ABI-L2-CMIPF full
disks). Files are read by HTTP range, so only the parts around a storm travel.

    pip install numpy scipy pillow h5py
    python3 migrate/build_clouds.py            # all of it, about 25 minutes
    python3 migrate/build_clouds.py storms 145 # one scene

storms   One picture per scene in SCENES: real tropical cyclones over open ocean,
         near local noon. Each is centred on the storm and stretched so that a
         point r degrees out lands (r / 8) ** 0.6 of the way to the edge, which
         gives the core most of the pixels. A 512x768 grey webp holds the square
         root of cloud albedo on top (512x512) and cloud-top height below
         (256x256, from 10.3 um temperature: 0 = clear sea, 1 = -83 C).
sky      Four storm-free Pacific days, 62N to 6S, joined into a picture that
         repeats every 180 degrees of longitude (sky_v albedo, sky_t height).
detail   A tile of trade-wind cumulus at 1 km, mean removed, for close-ups.

Scene ids are arbitrary but permanent. Positions and winds are best-track values
interpolated to the hour; names are from HURDAT2.
"""
import datetime as dt
import io
import json
import os
import re
import sys
import time
import urllib.request
import warnings
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

import h5py
import numpy as np
from PIL import Image
from scipy.ndimage import convolve, gaussian_filter, percentile_filter, zoom

warnings.filterwarnings('ignore')
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'assets', 'clouds')

# id: (stage of life, UTC hour, lat, lon, kt, real storm)
SCENES = {
    # depressions
    7: ('l0', '2023062214', 11.10, -42.70, 30, 'Cindy'), 17: ('l0', '2024062814', 8.93, -40.17, 30, 'Beryl'),
    19: ('l0', '2020070416', 31.30, -68.47, 30, 'Edouard'), 25: ('l0', '2020062622', 12.33, -139.23, 30, 'Boris'),
    28: ('l0', '2022092820', 13.77, -124.80, 20, 'Newton'), 2: ('l0', '2023101616', 18.37, -51.80, 20, 'Sean'),
    # tropical storms
    33: ('l1', '2023100820', 17.47, -112.77, 60, 'Lidia'), 34: ('l1', '2022072720', 12.47, -106.73, 42, 'Frank'),
    47: ('l1', '2024082222', 15.63, -142.37, 35, 'Hone'), 60: ('l1', '2023110418', 10.20, -109.80, 40, 'Pilar'),
    62: ('l1', '2023091716', 24.17, -49.20, 53, 'Nigel'), 63: ('l1', '2023062116', 13.20, -52.87, 53, 'Bret'),
    # sheared tropical storms
    42: ('s1', '2022091516', 16.33, -54.40, 48, 'Fiona'), 44: ('s1', '2019090614', 26.60, -38.33, 42, 'Gabrielle'),
    18: ('s1', '2019080422', 18.90, -148.80, 32, 'Flossie'), 37: ('s1', '2024082720', 17.53, -129.53, 45, 'Hector'),
    # Category 1 and 2
    66: ('l2', '2022080820', 20.50, -114.20, 68, 'Howard'), 67: ('l2', '2023071320', 12.80, -118.57, 75, 'Calvin'),
    71: ('l2', '2021090214', 13.40, -33.87, 70, 'Larry'), 74: ('l2', '2023101818', 15.30, -107.90, 65, 'Norma'),
    81: ('l2', '2019090220', 17.10, -113.13, 78, 'Juliette'), 92: ('l2', '2024081516', 25.23, -69.10, 78, 'Ernesto'),
    # sheared hurricanes
    82: ('s2', '2023063020', 17.40, -112.70, 87, 'Adrian'), 88: ('s2', '2024100714', 16.27, -41.23, 68, 'Leslie'),
    114: ('s2', '2019073122', 14.87, -148.83, 93, 'Erick'), 94: ('s2', '2022071422', 17.17, -142.37, 78, 'Darby'),
    # Category 3
    97: ('l3', '2023081820', 18.53, -112.13, 112, 'Hilary'), 99: ('l3', '2024063016', 10.77, -55.13, 110, 'Beryl'),
    102: ('l3', '2021081320', 17.37, -112.63, 102, 'Linda'), 103: ('l3', '2019092614', 15.47, -40.07, 108, 'Lorenzo'),
    104: ('l3', '2024100314', 20.30, -45.77, 112, 'Kirk'), 110: ('l3', '2022071220', 14.60, -131.00, 102, 'Darby'),
    111: ('l3', '2023071420', 13.80, -124.37, 107, 'Calvin'), 119: ('l3', '2024082120', 16.27, -123.27, 93, 'Gilma'),
    # Category 4 and 5
    126: ('l4', '2023082816', 27.97, -71.03, 125, 'Franklin'), 127: ('l4', '2023080622', 12.77, -142.47, 120, 'Dora'),
    131: ('l4', '2019070320', 14.27, -127.40, 118, 'Barbara'), 133: ('l4', '2024102320', 14.13, -115.27, 128, 'Kristy'),
    138: ('l4', '2023090620', 14.83, -111.53, 123, 'Jova'), 141: ('l4', '2019092714', 19.13, -42.97, 117, 'Lorenzo'),
    142: ('l4', '2019073022', 13.67, -144.47, 115, 'Erick'), 145: ('l4', '2021092616', 14.00, -50.20, 133, 'Sam'),
    147: ('l4', '2019070220', 12.73, -123.20, 128, 'Barbara'), 152: ('l4', '2024102420', 14.17, -121.40, 140, 'Kristy'),
    # turning extratropical
    69: ('et', '2023092016', 36.20, -53.97, 80, 'Nigel'), 73: ('et', '2020091516', 38.33, -57.63, 87, 'Paulette'),
    75: ('et', '2022090514', 40.13, -43.93, 75, 'Danielle'), 76: ('et', '2023091414', 36.40, -39.93, 70, 'Margot'),
    90: ('et', '2023091516', 36.43, -66.83, 75, 'Lee'), 91: ('et', '2020092016', 28.33, -63.07, 82, 'Teddy'),
    # spinning down
    40: ('dy', '2019090720', 24.43, -129.27, 35, 'Juliette'), 45: ('dy', '2022061920', 19.03, -112.50, 35, 'Blas'),
    6: ('dy', '2024080820', 21.83, -124.27, 30, 'Emilia'), 23: ('dy', '2019072420', 20.83, -119.60, 25, 'Dalila'),
    35: ('dy', '2022092220', 17.83, -109.00, 50, 'Newton'),
}
SKY_DAYS = ['2021-09-22', '2023-07-11', '2024-09-13', '2021-09-09']     # no tropical cyclone within a day in this part of the Pacific
SKY_WIDE, SKY_SEAM = 45, 14                               # degrees; 4 days x 45 = 180. Further east is grey stratocumulus
RMAX, WARP = 8.0, 0.6                                      # keep in step with plate() in js/gfx/shaders.js


# ---- reading GOES ----------------------------------------------------------
def get(url, span=None, tries=4):
    for k in range(tries):
        try:
            head = {'Range': f'bytes={span[0]}-{span[1]}'} if span else {}
            return urllib.request.urlopen(urllib.request.Request(url, headers=head), timeout=60).read()
        except Exception:
            if k == tries - 1:
                raise
            time.sleep(1.5 * (k + 1))


class Remote(io.RawIOBase):
    """A seekable remote file that h5py can read, fetched in 256 KB blocks."""
    BLOCK = 1 << 18

    def __init__(self, url, size):
        self.url, self.size, self.pos, self.blocks = url, size, 0, {}

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def block(self, i):
        if i not in self.blocks:
            self.blocks[i] = get(self.url, (i * self.BLOCK, min(self.size, (i + 1) * self.BLOCK) - 1))
        return self.blocks[i]

    def prefetch(self, spans):
        need = sorted({i for a, b in spans for i in range(a // self.BLOCK, (b - 1) // self.BLOCK + 1)} - set(self.blocks))
        with ThreadPoolExecutor(12) as ex:
            list(ex.map(self.block, need))

    def readinto(self, buf):
        n = min(len(buf), self.size - self.pos)
        if n <= 0:
            return 0
        out, i, off = bytearray(), self.pos // self.BLOCK, self.pos % self.BLOCK
        while len(out) < n:
            out += self.block(i)[off:off + n - len(out)]
            off, i = 0, i + 1
        buf[:n] = out
        self.pos += n
        return n


def satellite(lon, t):
    if lon > -103:
        return 'noaa-goes16', -75.0
    return ('noaa-goes18' if t >= dt.datetime(2023, 1, 5) else 'noaa-goes17'), -137.0


def full_disk(bucket, t, band):
    """Open the full disk nearest to t (same hour) for one ABI band."""
    pre = f'ABI-L2-CMIPF/{t.year}/{t.timetuple().tm_yday:03d}/{t.hour:02d}/OR_ABI-L2-CMIPF-M6C{band:02d}'
    xml = get(f'https://{bucket}.s3.amazonaws.com/?list-type=2&prefix={pre}&max-keys=1000').decode()
    keys = re.findall(r'<Key>(.*?)</Key>.*?<Size>(\d+)</Size>', xml)
    key, size = min(keys, key=lambda k: abs(int(re.search(r'_s\d{9}(\d\d)', k[0])[1]) - t.minute))
    f = Remote(f'https://{bucket}.s3.amazonaws.com/{key}', int(size))
    return f, h5py.File(f, 'r')


RE, RP, SAT = 6378137.0, 6356752.31414, 35786023.0 + 6378137.0


def scan_angles(lat, lon, lon0):
    p = np.radians(lat)
    lc = np.arctan((RP / RE) ** 2 * np.tan(p))
    rc = RP / np.sqrt(1 - (1 - (RP / RE) ** 2) * np.cos(lc) ** 2)
    d = np.radians(lon - lon0)
    sx, sy, sz = SAT - rc * np.cos(lc) * np.cos(d), -rc * np.cos(lc) * np.sin(d), rc * np.sin(lc)
    seen = SAT * (SAT - sx) >= sy ** 2 + (RE / RP) ** 2 * sz ** 2
    return np.where(seen, np.arcsin(-sy / np.sqrt(sx * sx + sy * sy + sz * sz)), np.nan), np.where(seen, np.arctan(sz / sx), np.nan)


def sample(h, f, lat, lon, lon0, step=1):
    """Bilinear CMI at lat, lon, after averaging step x step source pixels."""
    v, at = h['CMI'], lambda k, a: float(h[k].attrs[a][0])
    x, y = scan_angles(lat, lon, lon0)
    ci, ri = (x - at('x', 'add_offset')) / at('x', 'scale_factor'), (y - at('y', 'add_offset')) / at('y', 'scale_factor')
    n = v.shape[0]
    a, b = int(max(0, np.nanmin(ri) - 2 * step)), int(min(n, np.nanmax(ri) + 3 * step))
    c, d = int(max(0, np.nanmin(ci) - 2 * step)), int(min(n, np.nanmax(ci) + 3 * step))
    a -= a % step
    c -= c % step
    b, d = a + (b - a) // step * step, c + (d - c) // step * step
    ch, spans = v.chunks, []
    for r in range(a // ch[0], (b - 1) // ch[0] + 1):
        for q in range(c // ch[1], (d - 1) // ch[1] + 1):
            i = v.id.get_chunk_info_by_coord((r * ch[0], q * ch[1]))
            if i.byte_offset is not None:
                spans.append((i.byte_offset, i.byte_offset + i.size))
    f.prefetch(spans)
    raw = v[a:b, c:d]
    z = raw.astype('f4') * float(v.attrs['scale_factor'][0]) + float(v.attrs['add_offset'][0])
    z[raw == v.attrs['_FillValue'][0]] = np.nan
    if step > 1:
        z = np.nanmean(z.reshape(z.shape[0] // step, step, z.shape[1] // step, step), axis=(1, 3))
    R, C = (ri - a - (step - 1) / 2) / step, (ci - c - (step - 1) / 2) / step
    ok = np.isfinite(R) & np.isfinite(C)
    R, C = np.where(ok, R, 0), np.where(ok, C, 0)
    i = np.clip(np.floor(R).astype(int), 0, z.shape[0] - 2)
    j = np.clip(np.floor(C).astype(int), 0, z.shape[1] - 2)
    fr, fc = np.clip(R - i, 0, 1), np.clip(C - j, 0, 1)
    o = (z[i, j] * (1 - fc) + z[i, j + 1] * fc) * (1 - fr) + (z[i + 1, j] * (1 - fc) + z[i + 1, j + 1] * fc) * fr
    o[~ok] = np.nan
    return o


def cos_sun(t, lat, lon):
    g = 2 * np.pi * (t.timetuple().tm_yday + (t.hour + t.minute / 60) / 24 - 1) / 365.25
    dec = .006918 - .399912 * np.cos(g) + .070257 * np.sin(g) - .006758 * np.cos(2 * g) + .000907 * np.sin(2 * g)
    eq = 229.18 * (.000075 + .001868 * np.cos(g) - .032077 * np.sin(g) - .014615 * np.cos(2 * g) - .040849 * np.sin(2 * g))
    ha, p = np.radians((t.hour * 60 + t.minute + eq + 4 * lon) / 4 - 180), np.radians(lat)
    return np.sin(p) * np.sin(dec) + np.cos(p) * np.cos(dec) * np.cos(ha)


def thin(a, n, how=np.mean):
    return how(a.reshape(a.shape[0] // n, n, a.shape[1] // n, n), axis=(1, 3))


# ---- storms ----------------------------------------------------------------
def warped(n, ss=1):
    """Offsets from the centre in degrees (east, north) for an n x n stretched picture."""
    g = (np.arange(n * ss) + .5) / (n * ss) * 2 - 1
    X, Y = np.meshgrid(g, -g)
    h = np.hypot(X, Y)
    r = RMAX * h ** (1 / WARP)
    return X / h * r, Y / h * r


def find_eye(h, f, lat, lon, lon0):
    """Best warm spot in a colder ring within 0.6 degrees of the best-track centre."""
    disk = lambda n: np.hypot(*np.meshgrid(np.arange(-n, n + 1), np.arange(-n, n + 1)))
    g = np.arange(-.9, .901, .02)
    X, Y = np.meshgrid(g, -g)
    t = sample(h, f, lat + Y, lon + X / np.cos(np.radians(lat)), lon0)
    k1, q = (disk(5) <= 5).astype('f4'), disk(24)
    k2 = ((q > 16) & (q <= 24)).astype('f4')
    s = convolve(t, k1 / k1.sum(), mode='nearest') - convolve(t, k2 / k2.sum(), mode='nearest')
    s[np.hypot(X, Y) > .62] = -99
    i = np.unravel_index(np.argmax(s), s.shape)
    return float(s[i]), lat + Y[i], lon + X[i] / np.cos(np.radians(lat))


def fetch_scene(key, n=1024):
    _, when, lat, lon, kt, _ = SCENES[key]
    t, warm = dt.datetime.strptime(when, '%Y%m%d%H'), 0
    bucket, lon0 = satellite(lon, t)
    f, h = full_disk(bucket, t, 13)
    if kt >= 62:
        warm, a, o = find_eye(h, f, lat, lon, lon0)
        if warm > 8:
            lat, lon = a, o
    X, Y = warped(n)
    la = lat + Y
    T = sample(h, f, la, lon + X / np.cos(np.radians(np.clip(la, -60, 60))), lon0)
    f, h = full_disk(bucket, t, 2)
    X, Y = warped(n, 2)
    la = lat + Y
    lo = lon + X / np.cos(np.radians(np.clip(la, -60, 60)))
    V = thin(sample(h, f, la, lo, lon0, 2) / np.clip(cos_sun(t, la, lo), .25, 1), 2)
    return T.astype('f4'), V.astype('f4'), warm


def clear_sky(V, H, n, base, caps, size):
    """What the sea alone would reflect, sun glint included, from the darkest pixels nearby."""
    p = percentile_filter(thin(V, n, np.min), caps[0], size=size)
    cloudy = percentile_filter(thin(H, n), 70, size=9)
    p = np.clip(p, base * .9, base + np.interp(cloudy, [.05, .16], caps[1:]))
    return zoom(gaussian_filter(p, 3), n, order=1)


def build_storm(key):
    kind, when, _, _, kt, name = SCENES[key]
    T, V, warm = fetch_scene(key)
    V, T = np.where(np.isfinite(V), V, np.nanmedian(V)), np.where(np.isfinite(T), T, np.nanmedian(T))
    X, Y = warped(V.shape[0])
    r = np.hypot(X, Y)
    h = (r / RMAX) ** WARP
    sea = np.percentile(T[r < 8], 97)
    H = np.clip((sea - T) / (sea - 190), 0, 1)
    p = clear_sky(V, H, 8, np.percentile(V[r < 9], 2), (20, .34, .09), 13)
    A = np.clip((V - p - .008) / (.95 - p), 0, 1)
    # What is left over clear water is an even grey film, so take that off as well.
    film = gaussian_filter(percentile_filter(thin(A, 8), 15, size=5), 1.5) * np.clip((.24 - gaussian_filter(thin(H, 8), 1.5)) / .12, 0, 1)
    A = np.clip((A - zoom(np.minimum(film, .16), 8, order=1)) / .97, 0, 1)
    # Mean height by distance gives the size of the cold shield and of the eye.
    b = np.arange(0, 8, .05)
    k = np.digitize(r.ravel(), b) - 1
    w = k < len(b)
    P = np.bincount(k[w], H.ravel()[w], minlength=len(b)) / np.maximum(np.bincount(k[w], minlength=len(b)), 1)
    core = P[8:20].max()
    rc, eye = float(b[np.argmax((P < core * .55) & (b > .6))]), 0.
    if warm > 12 and kind in ('l2', 'l3', 'l4', 'et'):
        j = 4 + int(np.argmax(P[4:16]))
        eye = float(np.interp((P[0] + P[j]) / 2, P[:j + 1], b[:j + 1] + .025))
    # Which way the thunderstorms lean.
    M = r < 4.5
    q = (H ** 2 * (h / np.maximum(r, 1e-3)) ** -2)[M]
    ax, ay = (q * X[M]).sum() / q.sum(), (q * Y[M]).sum() / q.sum()
    # The sharpest cores were seen at 2 km, so nudge their coldest tops to what the wind says.
    want = {'l2': .86, 'l3': .92, 'l4': .95, 's2': .84}.get(kind, core)
    H = np.clip(H * np.clip(want / core, .94, 1.2) ** np.clip((H - .25) / .3, 0, 1), 0, 1)
    im = np.zeros((768, 512), 'u1')
    im[:512] = np.round(thin(A, 2) ** .5 * 255)
    im[512:, :256] = np.round(thin(H, 4) * 255)
    im[512:, 256:] = im[512:, 255:256]
    Image.fromarray(im).save(os.path.join(OUT, f'{key:03d}.webp'), quality=74, method=6)
    return dict(id=key, c=kind, kt=kt, rc=round(rc, 2), eye=round(eye, 3), dir=round(float(np.arctan2(ay, ax)), 2), name=name, on=f'{when[:4]}-{when[4:6]}-{when[6:8]}')


def write_plates(rows):
    js = lambda v: json.dumps(v).replace('"', "'")
    with open(os.path.join(ROOT, 'js', 'gfx', 'plates.js'), 'w') as f:
        f.write('/* plates.js: written by migrate/build_clouds.py. One row per real satellite scene:\n'
                ' * stage of life, wind (kt), radius of the cold shield and of the eye (degrees), the\n'
                ' * direction its thunderstorms lean (radians from east), and whose clouds they are. */\n'
                'export const PLATES = [\n' + ''.join('  { ' + ', '.join(f'{k}: {js(v)}' for k, v in r.items()) + ' },\n' for r in rows) + '];\n')


# ---- sky and detail --------------------------------------------------------
def fetch_sky(day, per_deg=24, hour=22):
    t = dt.datetime.fromisoformat(day).replace(hour=hour)
    bucket, lon0 = satellite(-150, t)
    O, L = np.meshgrid(-191 + (np.arange((SKY_WIDE + SKY_SEAM) * per_deg) + .5) / per_deg, 62 - (np.arange(68 * per_deg) + .5) / per_deg)
    f, h = full_disk(bucket, t, 13)
    T = sample(h, f, L, O, lon0)
    f, h = full_disk(bucket, t, 2)
    V = np.concatenate([sample(h, f, L[i:i + 272], O[i:i + 272], lon0, 8) for i in range(0, len(L), 272)])
    return T, V / np.clip(cos_sun(t, L, O), .2, 1)


def edge(n, s):              # columns a shift by s would wrap around
    e = np.zeros(n)
    e[:s if s > 0 else 0] = 1
    e[n + s if s < 0 else n:] = 1
    return e


def build_sky(per_deg=24):
    Vs, Ts = [], []
    for day in SKY_DAYS:
        T, V = fetch_sky(day, per_deg)
        V, T = np.where(np.isfinite(V), V, .05).astype('f4'), np.where(np.isfinite(T), T, 290).astype('f4')
        rows = np.arange(len(T))
        sea = [np.percentile(T[max(0, i - 60):i + 60], 96) for i in rows[::24]]
        sea = np.interp(rows, rows[::24], gaussian_filter(np.array(sea), 2))[:, None]
        H = np.clip((sea - T) / (sea - 190), 0, 1)
        p = clear_sky(V, H, 8, np.percentile(V, 2), (15, .36, .07), 9)
        Vs.append(np.clip((V - p - .006) / (.92 - p), 0, 1) ** .5)
        Ts.append(H)

    # Neighboring days overlap by SKY_SEAM degrees. Walk down the overlap along the path where the
    # two skies agree best and are clearest, and blend only near it, so no cloud is cut straight.
    w, f = SKY_WIDE * per_deg, SKY_SEAM * per_deg
    masks = []
    for i in range(len(Vs)):
        va, vb, ha, hb = Vs[i - 1][:, w:w + f], Vs[i][:, :f], Ts[i - 1][:, w:w + f], Ts[i][:, :f]
        cost = np.abs(va - vb) + np.abs(ha - hb) + .5 * np.maximum(va, vb) + .5 * np.maximum(ha, hb)
        cost = gaussian_filter(cost, per_deg * .35) + 4 * np.maximum(0, np.abs(np.linspace(-1, 1, f)) - .8)[None]
        best = cost.copy()
        for y in range(1, len(best)):
            best[y] += np.min([np.roll(best[y - 1], s) + abs(s) * .03 + (1e6 if s else 0) * edge(f, s) for s in range(-3, 4)], 0)
        x = np.empty(len(best), int)
        x[-1] = best[-1].argmin()
        for y in range(len(best) - 2, -1, -1):
            lo = max(0, x[y + 1] - 3)
            x[y] = lo + (best[y, lo:x[y + 1] + 4] + .03 * np.abs(np.arange(lo, min(f, x[y + 1] + 4)) - x[y + 1])).argmin()
        here = gaussian_filter(cost[np.arange(len(x)), x], per_deg)                       # no clear gap here: fade over a wider strip instead
        wide = np.minimum(per_deg * (1.1 + 9 * np.clip(here - .25, 0, 1)), 2 * np.minimum(x + per_deg, f - x + per_deg))[:, None]
        soft = np.clip((np.arange(f)[None] - gaussian_filter(x.astype('f4'), per_deg * .3)[:, None]) / wide + .5, 0, 1)
        soft[:, 0], soft[:, -1] = 0, 1
        masks.append(soft * soft * (3 - 2 * soft))

    def join(strips):          # each strip blended into the next, and the last into the first
        out = []
        for i, a in enumerate(strips):
            s = a[:, :w].copy()
            s[:, :f] = strips[i - 1][:, w:w + f] * (1 - masks[i]) + s[:, :f] * masks[i]
            out.append(s)
        return np.concatenate(out, 1)

    for name, strips, size in (('sky_v', Vs, (4096, 1600)), ('sky_t', Ts, (2048, 800))):
        Image.fromarray((join(strips) * 255).round().astype('u1')).resize(size, Image.LANCZOS).save(os.path.join(OUT, f'{name}.webp'), quality=62, method=6)


def build_detail(n=512, span=660, per_deg=112):
    t = dt.datetime(2020, 8, 31, 22)
    bucket, lon0 = satellite(-150, t)
    f, h = full_disk(bucket, t, 2)
    O, L = np.meshgrid(-147 + np.arange(span) / per_deg / np.cos(np.radians(27)), 27 - np.arange(span) / per_deg)
    v = np.sqrt(np.clip(sample(h, f, L, O, lon0) / np.clip(cos_sun(t, L, O), .2, 1) - .035, 0, 1))
    k = np.linspace(0, 1, span - n)
    k = k * k * (3 - 2 * k)
    v[:span - n] = v[:span - n] * k[:, None] + v[n:] * (1 - k[:, None])
    v = v[:n]
    v[:, :span - n] = v[:, :span - n] * k + v[:, n:] * (1 - k)
    v = v[:, :n]
    blur = lambda a, s: gaussian_filter(a, s, mode='wrap')
    hp = v - blur(v, 5)
    d = np.clip(.5 + .13 * hp / (np.sqrt(blur(hp ** 2, 34)) + .035), 0, 1)
    Image.fromarray((d * 255).round().astype('u1')).save(os.path.join(OUT, 'detail.webp'), quality=62, method=6)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    what, only = (sys.argv[1] if len(sys.argv) > 1 else 'all'), [int(a) for a in sys.argv[2:]]
    if what in ('all', 'storms'):
        with ProcessPoolExecutor(6) as ex:
            rows = list(ex.map(build_storm, only or SCENES))
        if only:
            print(*rows, sep='\n')
        else:
            write_plates(rows)
    if what in ('all', 'sky'):
        build_sky()
    if what in ('all', 'detail'):
        build_detail()
