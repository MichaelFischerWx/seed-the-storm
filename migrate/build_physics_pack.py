#!/usr/bin/env python3
"""Build data/air and data/ocean, everything the storm model reads day by day.

  data/air/YYYY_MM.bin.gz   daily, 2 degrees, 0-60N: steering wind (m/s), 200-850 hPa
                            shear vector (m/s), 600 hPa relative humidity (%)
  data/ocean/MM.bin.gz      climatology, 1 degree: mixed-layer depth (m) and how fast
                            the water cools in the 100 m below it (K per 100 m)

Sources, all public over HTTPS:
  winds, humidity  WeatherBench 2 daily ERA5, 1.5 degrees
  real storms      IBTrACS, from the subset inside the huracanpy wheel
  ocean            NOAA UFS replay for GEFSv13, MOM6 at 1 degree, 1994-1998

The real storms of the day are taken out first: around each best-track position the
azimuthal-mean circulation and the moist core are subtracted out to about 1000 km.
Otherwise they would steer, shear and moisten the invented storms, and a test against
real storms would flatter the model, because a vortex tows whatever sits inside it.

  pip install numpy scipy numcodecs
  pip download --no-deps huracanpy && unzip huracanpy-*.whl
  python migrate/build_physics_pack.py --out data --tracks huracanpy/_data/_ibtracs_files/jtwc.csv
  python migrate/build_physics_pack.py --out /tmp/x --tracks ... --years 1997 1997     # one year

Bytes are delta-coded along longitude, then latitude, before gzip; js/sim/era5.js
undoes that. data/manifest.json describes the grids and scale factors.
"""
import argparse, collections, csv, datetime as dt, gzip, json, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numcodecs, numpy as np
from scipy.ndimage import gaussian_filter1d

GCS = "https://storage.googleapis.com"
WB2 = f"{GCS}/weatherbench2/datasets/era5_daily/1959-2023_01_10-1h-240x121_equiangular_with_poles_conservative.zarr"
UFS = f"{GCS}/noaa-ufs-gefsv13replay/ufs-hr1/1.00-degree/06h-freq/zarr/mom6.zarr"
LAT2, LON2 = np.arange(60, -1, -2.0), np.arange(-180, 180, 2.0)
LAT, LON = np.arange(75, -15.1, -1.5), np.arange(0, 360, 1.5)
# Fitted to the motion of real storms, even years 1991-2020: WB2 level index -> weight.
STEER = {10: 0.14, 9: 0.38, 7: 0.10, 6: 0.18, 3: 0.07}            # 850 700 500 400 200 hPa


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
def storms(path):
    """{day: [(lat, lon), ...]}: daily-mean position of every named or numbered storm."""
    raw = collections.defaultdict(list)
    for r in csv.DictReader(open(path)):
        if r["wind"] and float(r["lat"]) > 0 and float(r["wind"]) >= 20:
            raw[r["time"][:10], r["track_id"]].append((float(r["lat"]), float(r["lon"])))
    out = collections.defaultdict(list)
    for (day, _), p in raw.items():
        p = np.array(p); out[day].append((p[:, 0].mean(), p[0, 1] + ((p[:, 1] - p[0, 1] + 540) % 360 - 180).mean()))
    return out


def around(la, lo, km):
    """Grid points within km of a storm: indices, offsets in km, distance."""
    i = np.where(abs(LAT - la) <= km / 111)[0]; dx = (LON - lo + 540) % 360 - 180
    j = np.where(abs(dx) <= km / 111 / np.cos(np.radians(min(70, la + km / 111))))[0]; I, J = np.meshgrid(i, j, indexing="ij")
    X, Y = dx[J] * 111.2 * np.cos(np.radians((LAT[I] + la) / 2)), (LAT[I] - la) * 111.2; r = np.hypot(X, Y); s = r < km
    return I[s], J[s], X[s], Y[s], np.maximum(r[s], 1)


def ring_mean(z, r, step=150):
    """Azimuthal mean of z, evaluated back at each point."""
    k = (r / step).astype(int); f = r / step - k; n = k.max() + 2
    p = (np.bincount(k, z * (1 - f), n) + np.bincount(k + 1, z * f, n)) / np.maximum(np.bincount(k, 1 - f, n) + np.bincount(k + 1, f, n), 1e-6)
    return p, k, f


def strip_vortex(u, v, la, lo):
    I, J, X, Y, r = around(la, lo, 1500); U, V, near = u[I, J], v[I, J], r < 700
    a, b, fade = U - U[near].mean(), V - V[near].mean(), np.clip((1300 - r) / 500, 0, 1)
    for ex, ey in ((-Y / r, X / r), (X / r, Y / r)):                # swirl, then inflow
        p, k, f = ring_mean(a * ex + b * ey, r); p[0] = 0; w = (p[k] * (1 - f) + p[k + 1] * f) * fade
        u[I, J] -= w * ex; v[I, J] -= w * ey


def strip_moisture(q, la, lo):
    I, J, X, Y, r = around(la, lo, 1200); far = (r > 700) & (r < 1050); p, k, f = ring_mean(q[I, J], r)
    q[I, J] -= (p[k] * (1 - f) + p[k + 1] * f - q[I, J][far].mean()) * np.clip((1000 - r) / 400, 0, 1)


def disc(a, km=500):
    out, n = np.zeros_like(a), int(km / 166.8)
    for i, la in enumerate(LAT):
        w = 0
        for d in range(-n, n + 1):
            c = np.cos(np.radians(min(80, abs(la)))); k = int(((km / 166.8) ** 2 - d * d) ** 0.5 / c)
            for e in range(-k, k + 1):
                out[:, i] += np.roll(a[:, min(60, max(0, i + d))], -e, 1); w += 1
        out[:, i] /= w
    return out


def to2deg(a):
    fi, fj = (75 - LAT2) / 1.5, (LON2 % 360) / 1.5; i, j = fi.astype(int), fj.astype(int); di, dj, k = (fi - i)[:, None], (fj - j)[None], (j + 1) % 240
    at = lambda p, q: a[:, p][:, :, q]
    return at(i, j) * (1 - di) * (1 - dj) + at(i + 1, j) * di * (1 - dj) + at(i, k) * (1 - di) * dj + at(i + 1, k) * di * dj


def air(out, meta, real, y, months):
    first, last = dt.date(y, months[0], 1), dt.date(y + months[-1] // 12, months[-1] % 12 + 1, 1); a, b = ((d - dt.date(1959, 1, 1)).days for d in (first, last))
    def field(var, *combos):                                      # weighted sums over levels, [day, lat 75..-15, lon]
        def one(c):
            x = chunk(WB2, meta, f"{var}/{c}.0.0.0", "<f4", (48, 13, 240, 121)); return [np.swapaxes(sum(w * x[:, l] for l, w in m.items()), 1, 2)[:, ::-1][:, 10:71] for m in combos]
        with ThreadPoolExecutor(3) as ex:
            C = list(ex.map(one, range(a // 48, (b - 1) // 48 + 1)))
        return [np.concatenate([c[n] for c in C])[a - a // 48 * 48:][: b - a].astype("f8") for n in range(len(combos))]
    shear = {3: 1, 10: -1}; (U, su), (V, sv), (q,), (T,) = field("u_component_of_wind", STEER, shear), field("v_component_of_wind", STEER, shear), field("specific_humidity", {8: 1}), field("temperature", {8: 1})
    rh = np.clip(100 * (q * 600 / (0.622 + 0.378 * q)) / (6.112 * np.exp(17.67 * (T - 273.15) / (T - 29.65))), 0, 100)
    for d in range(b - a):
        for la, lo in real[(first + dt.timedelta(d)).isoformat()]:
            strip_vortex(U[d], V[d], la, lo); strip_vortex(su[d], sv[d], la, lo); strip_moisture(rh[d], la, lo)
    F = [byte(to2deg(smooth(U, 2)), 2.5, 128), byte(to2deg(smooth(V, 2)), 2.5, 128), byte(to2deg(disc(su)), 2, 128), byte(to2deg(disc(sv)), 2, 128), byte(to2deg(smooth(rh, 1.6)), 2.5)]
    for m in months:
        i = (dt.date(y, m, 1) - first).days; n = (dt.date(y + m // 12, m % 12 + 1, 1) - dt.date(y, m, 1)).days
        write(f"{out}/air/{y}_{m:02d}.bin.gz", np.stack([f[i : i + n] for f in F]))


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
    p.add_argument("--out", required=True); p.add_argument("--years", nargs=2, type=int, default=(1991, 2020)); p.add_argument("--months", nargs=2, type=int, default=(6, 12)); p.add_argument("--only", choices=("air", "ocean")); p.add_argument("--tracks", help="IBTrACS subset (jtwc.csv) from huracanpy")
    a = p.parse_args(); months = range(a.months[0], a.months[1] + 1); np.seterr(all="ignore")
    import warnings; warnings.simplefilter("ignore", RuntimeWarning)
    if a.only != "ocean":
        meta, real = json.loads(get(f"{WB2}/.zmetadata"))["metadata"], storms(a.tracks)
        for y in range(a.years[0], a.years[1] + 1):
            air(a.out, meta, real, y, months); print(f"air {y}", flush=True)
    if a.only != "air":
        ocean(a.out, months)
