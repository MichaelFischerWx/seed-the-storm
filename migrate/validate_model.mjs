/* validate_model.mjs — grow every real storm from its real birthplace and date, and
 * compare with what it did. Nothing about the real storm is used after hour 0.
 *
 *   pip download --no-deps huracanpy && unzip huracanpy-*.whl     # ships an IBTrACS subset
 *   node migrate/validate_model.mjs huracanpy/_data/_ibtracs_files/jtwc.csv [--years odd|even|all] [--sim js/sim]
 *
 * Storms: North Atlantic, East and West Pacific, North Indian, June-December
 * 1991-2020, from the first 35-kt fix. Winds are 1-minute, as in the game. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const root = resolve(import.meta.dirname, '..'), sim = resolve(arg('--sim', root + '/js/sim')), years = arg('--years', 'all');
globalThis.window = globalThis; globalThis.SEEDSTORM_DATA = { base: '/data' };
globalThis.fetch = async (u) => new Response(await readFile(root + String(u).split('?')[0]));
const { loadMonth } = await import(sim + '/era5.js'), { integrate } = await import(sim + '/model.js');

const T = new Map();
for (const l of (await readFile(process.argv[2], 'utf8')).split('\n').slice(1)) {
  const [id, season, basin, time, lat, lon, , wind] = l.split(','); if (!wind || !['NA', 'EP', 'WP', 'NI'].includes(basin) || +season < 1991 || +season > 2020) continue;
  const t = Date.parse(time.replace(' ', 'T') + 'Z'); if (t % 216e5) continue; if (!T.has(id)) T.set(id, []); T.get(id).push({ t, lat: +lat, lon: +lon, v: +wind, basin });
}
const wrap = (d) => ((d + 540) % 360) - 180, R = 111.195, LEAD = [24, 48, 72, 96, 120], err = LEAD.map(() => []), dv = LEAD.map(() => []), hold = LEAD.map(() => []), pk = [], groups = new Map();
for (const a of T.values()) {
  const i = a.findIndex((p) => p.v >= 35); if (i < 0) continue; const o = a.slice(i), d = new Date(o[0].t), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (m < 6 || y < 1991 || y > 2020 || (years === 'odd' && !(y % 2)) || (years === 'even' && y % 2) || o.length < 5) continue;
  const k = `${y}_${m}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push({ o, start: (o[0].t - Date.UTC(y, m - 1, 1)) / 864e5 });
}
let ms = 0, n = 0, ri = [0, 0, 0, 0];
for (const [k, list] of groups) {
  const [y, m] = k.split('_').map(Number), env = await loadMonth(y, m);
  for (const { o, start } of list) {
    env.start = start; const t0 = performance.now(), s = integrate(env, { lat: o[0].lat, lon: o[0].lon }); ms += performance.now() - t0; n++;
    const at = new Map(o.map((p) => [(p.t - o[0].t) / 36e5, p])), last = s.track.length - 1;
    LEAD.forEach((L, j) => { const p = at.get(L); if (!p) return; const q = s.track[Math.min(L, last)]; if (L <= last) err[j].push(Math.hypot((q.lat - p.lat) * R, wrap(q.lon - p.lon) * R * Math.cos((p.lat * Math.PI) / 180))); dv[j].push(Math.abs((L <= last ? q.v : 15) - p.v)); hold[j].push(Math.abs(35 - p.v)); });
    const hrs = [...at.keys()].filter((h) => h <= 360), end = Math.min(360, Math.max(...hrs)); pk.push([Math.max(...s.track.slice(0, end + 1).map((p) => p.v)), Math.max(...hrs.map((h) => at.get(h).v)), o[0].basin]);
    for (const h of hrs) if (h >= 24 && at.has(h - 24)) { ri[1]++; if (at.get(h).v - at.get(h - 24).v >= 30) ri[0]++; } for (let h = 24; h <= Math.min(last, end); h += 6) { ri[3]++; if (s.track[h].v - s.track[h - 24].v >= 30) ri[2]++; }
  }
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, q = (a, p) => { a = [...a].sort((x, y) => x - y); return Math.round(a[Math.floor(p * (a.length - 1))]); };
const corr = (P) => { const mx = mean(P.map((p) => p[0])), my = mean(P.map((p) => p[1])); let a = 0, b = 0, c = 0; for (const [x, y] of P) { a += (x - mx) * (y - my); b += (x - mx) ** 2; c += (y - my) ** 2; } return (a / Math.sqrt(b * c)).toFixed(2); };
console.log(`${n} storms (${years} years), ${(ms / n).toFixed(2)} ms each`);
console.log('hours            ', LEAD.join('   ')); console.log('track error km   ', err.map((a) => Math.round(mean(a))).join('  ')); console.log('wind error kt    ', dv.map((a) => mean(a).toFixed(1)).join('  ')); console.log('  "stays 35 kt"  ', hold.map((a) => mean(a).toFixed(1)).join('  '));
console.log('peak wind: correlation', corr(pk), '| by basin', ['NA', 'EP', 'WP', 'NI'].map((b) => `${b} ${corr(pk.filter((p) => p[2] === b))}`).join('  '));
console.log('peak wind percentiles 25/50/75/90: model', [.25, .5, .75, .9].map((p) => q(pk.map((x) => x[0]), p)).join('/'), ' real', [.25, .5, .75, .9].map((p) => q(pk.map((x) => x[1]), p)).join('/'));
console.log(`24-h periods with rapid intensification: model ${((ri[2] / ri[3]) * 100).toFixed(1)}%  real ${((ri[0] / ri[1]) * 100).toFixed(1)}%`);
