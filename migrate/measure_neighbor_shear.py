#!/usr/bin/env python3
"""How much 200-850 hPa shear does a storm put on its surroundings? Measured in ERA5.

For every storm-day, June to December, the shear around the storm is averaged over 500 km
discs, as the model feels it, and split into a part pointing away from the storm and a
part running clockwise around it. What was there anyway is removed by subtracting the mean
of the same place 8 days earlier and 8 days later. The curves fitted to even years are the
SWIRL and OUTFLOW constants in js/sim/model.js; odd years are the check.

  pip install numpy scipy numcodecs
  pip download --no-deps huracanpy && unzip huracanpy-*.whl
  python migrate/measure_neighbor_shear.py --tracks huracanpy/_data/_ibtracs_files/jtwc.csv [--years 1991 2020]

About 15 s a year on one core, and roughly half of that is the download.
"""
import argparse, collections, csv, datetime as dt, json
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from scipy.optimize import least_squares
from build_physics_pack import LAT, LON, WB2, chunk, disc, get

KM, LAG, STEP = 111.195, 8, 200
BINS = [(30, 40), (40, 50), (50, 65), (65, 85), (85, 105), (105, 130), (130, 190)]


def storm_days(path):
    """{date: [(lat, lon, wind kt)]}, daily means."""
    raw, out = collections.defaultdict(list), collections.defaultdict(list)
    for r in csv.DictReader(open(path)):
        if r["wind"] and float(r["lat"]) > 0 and float(r["wind"]) >= 20:
            raw[r["time"][:10], r["track_id"]].append((float(r["lat"]), float(r["lon"]), float(r["wind"])))
    for (day, _), p in raw.items():
        p = np.array(p); out[day].append((p[:, 0].mean(), p[0, 1] + ((p[:, 1] - p[0, 1] + 540) % 360 - 180).mean(), p[:, 2].mean()))
    return out


def shear(meta, year):
    """Daily 200 minus 850 hPa wind, 1 June to 31 December, with the storms left in."""
    a, b = ((dt.date(year + k, m, 1) - dt.date(1959, 1, 1)).days for k, m in ((0, 6), (1, 1))); C = range(a // 48, (b - 1) // 48 + 1)
    one = lambda q: (lambda x: np.swapaxes(x[:, 3] - x[:, 10], 1, 2)[:, ::-1][:, 10:71].astype("f8"))(chunk(WB2, meta, f"{q[0]}/{q[1]}.0.0.0", "<f4", (48, 13, 240, 121)))
    with ThreadPoolExecutor(2) as ex:
        R = list(ex.map(one, [(v, c) for v in ("u_component_of_wind", "v_component_of_wind") for c in C]))
    return [np.concatenate(R[k : k + len(C)])[a % 48 :][: b - a] for k in (0, len(C))]


def around(year, meta, days):
    """One row per storm-day: wind, then outward and clockwise shear by distance."""
    F, rows = [disc(x[LAG:-LAG] - (x[: -2 * LAG] + x[2 * LAG :]) / 2) for x in shear(meta, year)], []
    for d in range(len(F[0])):
        for la, lo, v in days.get((dt.date(year, 6, 1) + dt.timedelta(d + LAG)).isoformat(), []):
            if not 5 <= la <= 35:
                continue
            x = ((LON - lo + 540) % 360 - 180)[None] * KM * np.cos(np.radians((LAT + la) / 2))[:, None]; y = ((LAT - la) * KM)[:, None] + 0 * x
            r = np.hypot(x, y); m = (r < 2000) & (r > 1); k = (r[m] / STEP).astype(int); n = np.bincount(k, minlength=10); ex, ey, u, w = x[m] / r[m], y[m] / r[m], F[0][d][m], F[1][d][m]
            rows.append(np.r_[v, np.bincount(k, u * ex + w * ey, 10) / n, np.bincount(k, u * ey - w * ex, 10) / n])
    return np.array(rows)


def curve(p, v, r):
    return p[0] * np.sqrt(v[:, None] / 65) * np.exp(-((np.maximum(0, r - 600) / p[1]) ** p[2]))


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("--tracks", required=True); p.add_argument("--years", nargs=2, type=int, default=(1991, 2020)); a = p.parse_args()
    meta, days = json.loads(get(WB2 + "/.zmetadata"))["metadata"], storm_days(a.tracks); R = {0: [], 1: []}
    for y in range(a.years[0], a.years[1] + 1):
        R[y % 2].append(around(y, meta, days)); print(y, len(R[y % 2][-1]), "storm-days", flush=True)
    r = np.arange(STEP / 2, 2000, STEP)
    table = lambda q, o: np.array([q[(q[:, 0] >= lo) & (q[:, 0] < hi)][:, o : o + 10].mean(0) for lo, hi in BINS])
    even = np.concatenate(R[0]); odd = np.concatenate(R[1]) if R[1] else None; near = r > 400
    v = np.array([even[(even[:, 0] >= lo) & (even[:, 0] < hi)][:, 0].mean() for lo, hi in BINS]); n = np.array([((even[:, 0] >= lo) & (even[:, 0] < hi)).sum() for lo, hi in BINS]); w = np.sqrt(n / n.max())[:, None]
    for name, o in (("OUTFLOW", 1), ("SWIRL", 11)):
        t = table(even, o); fit = least_squares(lambda q: ((curve(q, v, r[near]) - t[:, near]) * w).ravel(), [4, 1000, 1.3]).x
        miss = lambda t: np.sqrt((((curve(fit, v, r[near]) - t[:, near]) * w) ** 2).mean())
        print(f"\n{name} = [{fit[0]:.2f}, {fit[1]:.0f}, {fit[2]:.2f}]   rms miss {miss(t):.2f} m/s" + (f", odd years {miss(table(odd, o)):.2f}" if odd is not None else ""))
        print("  wind kt  days " + "".join(f"{int(x):6d}" for x in r) + "  km")
        for (lo, hi), k, row in zip(BINS, n, t):
            print(f"  {lo:3d}-{hi:3d} {k:5d} " + "".join(f"{x:6.1f}" for x in row))
