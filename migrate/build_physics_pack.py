#!/usr/bin/env python3
"""Build data/air and data/ocean, the fields behind the intensity model.

  data/air/YYYY_MM.bin.gz   daily, 2 degrees, 0-60N: 200-850 hPa shear vector (mean
                            over a 500 km disc, m/s) and 600 hPa relative humidity (%)
  data/ocean/MM.bin.gz      climatology, 1 degree: mixed-layer depth (m) and how fast
                            the water cools in the 100 m below it (K per 100 m)

Sources, all public over HTTPS:
  winds     tc-atlas-ir-cache/era5_daily_1deg (ERA5, the source build_nh_pack.py uses)
  humidity  WeatherBench 2 daily ERA5, 1.5 degrees
  ocean     NOAA UFS replay for GEFSv13, MOM6 at 1 degree, 1994-1998

As in build_nh_pack.py, the 850 hPa wind is smoothed first so that the real storms of
the day do not shear the invented ones.

  pip install numpy scipy numcodecs
  python migrate/build_physics_pack.py --out data                    # everything (~30 min)
  python migrate/build_physics_pack.py --out /tmp/x --years 1997 1997 --months 9 9

Bytes are delta-coded along longitude, then latitude, before gzip; js/sim/era5.js
undoes that. data/manifest.json describes the grids and scale factors.
"""
import argparse, datetime as dt, gzip, json, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numcodecs, numpy as np
from scipy.ndimage import gaussian_filter1d

GCS = "https://storage.googleapis.com"
WIND = f"{GCS}/tc-atlas-ir-cache/era5_daily_1deg"
WB2 = f"{GCS}/weatherbench2/datasets/era5_daily/1959-2023_01_10-1h-240x121_equiangular_with_poles_conservative.zarr"
UFS = f"{GCS}/noaa-ufs-gefsv13replay/ufs-hr1/1.00-degree/06h-freq/zarr/mom6.zarr"
LAT2, LON2 = np.arange(60, -1, -2.0), np.arange(-180, 180, 2.0)


def get(url, tries=3):
    for k in range(tries):
        try:
            b = urllib.request.urlopen(url, timeout=60).read()
            return gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b
        except OSError:
            if k == tries - 1:
                raise


def chunk(root, meta, path, dtype, shape):
    codec = numcodecs.get_codec(meta[path.split("/")[0] + "/.zarray"]["compressor"])
    return np.frombuffer(codec.decode(get(f"{root}/{path}")), dtype).reshape(shape)


def write(path, frames):
    """frames: uint8 [..., lat, lon]"""
    d = frames.copy(); d[..., 1:] = frames[..., 1:] - frames[..., :-1]
    e = d.copy(); e[..., 1:, :] = d[..., 1:, :] - d[..., :-1, :]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(gzip.compress(e.tobytes(), 9, mtime=0))


byte = lambda a, k, o=0: np.clip(np.round(a * k + o), 0, 255).astype("u1")
smooth = lambda a, s: gaussian_filter1d(gaussian_filter1d(a, s, axis=2, mode="wrap"), s, axis=1, mode="nearest")


# ---- air --------------------------------------------------------------------
def wind(man, name, key):
    t = man[f"{name}/{key}"]; u = np.frombuffer(get(f"{WIND}/{name}/{key}.bin.gz"), "<u2").astype("f4")
    return np.where(u == 65535, np.nan, t["vmin"] + u * (t["vmax"] - t["vmin"]) / 65534).reshape(t["n_days"], 121, 360)


def disc(a, km=500):
    """Mean over a disc around each 2-degree point. a: [day, lat 60..-60, lon -180..179]"""
    out, n = np.empty((a.shape[0], 31, 180), "f4"), int(km / 111.2) + 1
    for i, la in enumerate(LAT2):
        acc, w = 0, 0
        for dy in range(-n, n + 1):
            q, half = min(120, max(0, round(60 - la) + dy)), (km / 111.2) ** 2 - dy * dy
            if half < 0:
                continue
            c = max(0.35, np.cos(np.radians(60 - q)))
            for dx in range(-int(half ** 0.5 / c), int(half ** 0.5 / c) + 1):
                acc = acc + np.roll(a[:, q], -dx, 1) * c; w += c
        out[:, i] = (acc / w)[:, ::2]
    return out


def humidity(meta, y, m, nd):
    first, days = (dt.date(y, m, 1) - dt.date(1959, 1, 1)).days, range(nd)
    def field(v):                                                 # level 8 = 600 hPa; 48 days per chunk
        c = {k: chunk(WB2, meta, f"{v}/{k}.0.0.0", "<f4", (48, 13, 240, 121))[:, 8] for k in {(first + d) // 48 for d in days}}
        return np.stack([c[(first + d) // 48][(first + d) % 48] for d in days])
    q, T = field("specific_humidity"), field("temperature")
    r = 100 * (q * 600 / (0.622 + 0.378 * q)) / (6.112 * np.exp(17.67 * (T - 273.15) / (T - 29.65)))
    r = smooth(np.clip(np.transpose(r, (0, 2, 1))[:, ::-1], 0, 100), 1.6)       # lat 90..-90, lon 0..358.5
    fi, fj = (90 - LAT2) / 1.5, (LON2 % 360) / 1.5; i, j = fi.astype(int), fj.astype(int); di, dj = (fi - i)[:, None], (fj - j)[None]
    at = lambda a, b: r[:, np.minimum(a, 120)][:, :, b % 240]
    return at(i, j) * (1 - di) * (1 - dj) + at(i + 1, j) * di * (1 - dj) + at(i, j + 1) * (1 - di) * dj + at(i + 1, j + 1) * di * dj


def air(out, man, meta, y, m):
    key = f"{y}_{m:02d}"
    with ThreadPoolExecutor(4) as ex:
        u2, v2, u8, v8 = ex.map(lambda n: wind(man, n, key), ("u200", "v200", "u850", "v850"))
    write(f"{out}/air/{key}.bin.gz", np.stack([byte(disc(u2 - smooth(u8, 3.0)), 2, 128), byte(disc(v2 - smooth(v8, 3.0)), 2, 128), byte(humidity(meta, y, m, len(u2)), 2.5)]))


# ---- ocean ------------------------------------------------------------------
def ocean(out, months):
    meta = json.loads(get(f"{UFS}/.zmetadata"))["metadata"]
    lat, lon, z = (chunk(UFS, meta, f"{n}/0", "<f8", (k,)) for n, k in (("lat", 192), ("lon", 384), ("z_l", 75)))
    hours = chunk(UFS, meta, "time/0", "<i8", (meta["time/.zarray"]["chunks"][0],)); t0 = dt.datetime(1993, 12, 31, 18)
    rows = np.where((lat > -2) & (lat < 62))[0]; r = slice(rows.min(), rows.max() + 1)

    def profile(k):
        T = chunk(UFS, meta, f"temp/{k}.0.0.0", "<f4", (75, 192, 384))[:, r].astype("f8"); bad = ~np.isfinite(T); T[bad] = np.nan
        I, J = np.indices(T[0].shape); Z = z[:, None, None]
        below = T < T[0] - 0.5; n = np.maximum(below.argmax(0), 1); a, b = T[n - 1, I, J], T[n, I, J]      # depth where it is 0.5 K cooler
        h = z[n - 1] + np.clip((a - T[0] + 0.5) / np.maximum(a - b, 1e-6), 0, 1) * (z[n] - z[n - 1])
        h = np.where(below.any(0), h, np.where(np.isfinite(T[0]), np.nanmax(np.where(bad, np.nan, Z), 0), np.nan))
        def at(d):
            n = np.clip(((Z <= d) & ~bad).sum(0) - 1, 0, 73); a, b = T[n, I, J], T[n + 1, I, J]
            return np.where(np.isfinite(b), a + np.clip((d - z[n]) / np.maximum(z[n + 1] - z[n], 1e-3), 0, 1) * (b - a), a)
        return h, at(h) - at(h + 100)

    def regrid(F, dflt):
        o = np.argsort(-lat[r]); F, L = F[o], lat[r][o]; la = np.arange(60, -1, -1.0)
        fi, fj = np.interp(-la, -L, np.arange(len(L)))[:, None], ((np.arange(-180, 180, 1.0) % 360) / 0.9375)[None]
        i, j = np.clip(fi.astype(int), 0, len(L) - 2), fj.astype(int) % 384; di, dj, k = fi - i, fj - fj.astype(int), (j + 1) % 384
        v = np.stack([F[i, j], F[i, k], F[i + 1, j], F[i + 1, k]]); w = np.stack([(1 - di) * (1 - dj), (1 - di) * dj, di * (1 - dj), di * dj])
        ok = np.isfinite(v); q = (ok * w).sum(0); G = np.where(q > 0.2, (np.where(ok, v, 0) * w).sum(0) / np.maximum(q, 1e-9), np.nan)
        for _ in range(8):                                        # spread a few cells inland so coasts sample real water
            P = np.stack([np.roll(np.pad(G, ((1, 1), (0, 0)), "edge")[1 + a:62 + a], b, 1) for a in (-1, 0, 1) for b in (-1, 0, 1)]); n = np.isfinite(P).sum(0)
            G = np.where(np.isfinite(G), G, np.where(n > 0, np.nansum(P, 0) / np.maximum(n, 1), np.nan))
        return np.where(np.isfinite(G), G, dflt)

    for m in months:
        T = [t0 + dt.timedelta(hours=int(h)) for h in hours]
        pick = [k for k, t in enumerate(T) if t.month == m and t.day in (3, 13, 23) and t.hour == 0 and t.year <= 1998]
        with ThreadPoolExecutor(3) as ex:
            H, G = zip(*ex.map(profile, pick))
        write(f"{out}/ocean/{m:02d}.bin.gz", np.stack([byte(regrid(np.nanmean(H, 0), 30), 1), byte(regrid(np.nanmean(G, 0), 6), 10)]))
        print(f"ocean {m:02d}", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", required=True); p.add_argument("--years", nargs=2, type=int, default=(1991, 2020)); p.add_argument("--months", nargs=2, type=int, default=(6, 12)); p.add_argument("--only", choices=("air", "ocean"))
    a = p.parse_args(); months = range(a.months[0], a.months[1] + 1); np.seterr(all="ignore")
    import warnings; warnings.simplefilter("ignore", RuntimeWarning)
    if a.only != "ocean":
        man, meta = json.loads(get(f"{WIND}/manifest.json"))["tiles"], json.loads(get(f"{WB2}/.zmetadata"))["metadata"]
        for y in range(a.years[0], a.years[1] + 1):
            for m in months:
                air(a.out, man, meta, y, m); print(f"air {y}_{m:02d}", flush=True)
    if a.only != "air":
        ocean(a.out, months)
