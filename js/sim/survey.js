/* survey.js — planting a storm anywhere: where it is allowed, and what every other
 * spot on the map would have made. The daily and the script that picks its days
 * (migrate/pick_daily.mjs) share this file, so they always agree. */
import { integrate, landFraction, pacCoast } from './model.js';
import { isWarmOcean, grid3 } from './deal.js';

/* [south, north, west, east]. Fewer than about 1 in 100 August to October storms in
 * the best tracks formed south of these lines, or nearer to Africa. */
export const WATERS = { atl: [9, 34, -98, -19], epac: [9, 24, -138, -92], wpac: [7, 30, 122, 168] };
export const STEP = 1.5;                       // degrees between the spots compared, about 160 km
export const tenth = (x) => Math.round(x * 10) / 10;

/* Why a storm cannot start here, or '' if it can. */
export function barred(env, key, lat, lon) {
  const [s, n, w, e] = WATERS[key];
  if (lat < s && lon > w && lon < e) return 'Too near the equator. Storms need the spin of the Earth to get going';
  if (lat < s || lat > n || lon < w || lon > e) return 'Stay inside the dashed line';
  if (key !== 'wpac' && lon < pacCoast(lat) !== (key === 'epac')) return 'That side of Central America is another ocean';
  return isWarmOcean(env, lat, lon) && landFraction(env, lat, lon) <= 0.4 ? '' : 'It needs warm, open ocean';
}
/* Grow one storm alone, or null where nothing survives its first half day. */
export function plant(env, lat, lon) { const s = integrate(env, { lat: grid3(lat), lon: grid3(lon) }); return s.track.length < 12 ? null : s; }

/* Every spot of an ocean on one day, a few at a time so the picture never stutters. */
export function survey(env, key) {
  const [s, n, w, e] = WATERS[key], spots = []; let k = 0;
  for (let lat = s; lat <= n; lat += STEP) for (let lon = w; lon <= e; lon += STEP) if (!barred(env, key, lat, lon)) spots.push({ lat, lon, ace: 0, v: 0 });
  const S = {
    spots, best: null, get done() { return k >= spots.length; }, get part() { return k / spots.length; },
    step(ms) { const t = performance.now(); while (k < spots.length) { const p = spots[k++], r = plant(env, p.lat, p.lon); if (r) { p.ace = tenth(r.ace); p.v = r.peakV; if (!S.best || p.ace > S.best.ace) S.best = p; } if (performance.now() - t > ms) break; } return S; },
  };
  return S;
}
