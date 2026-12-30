/* validate_neighbors.mjs — does the shear one storm puts on another belong in the model?
 * Runs the game's intensity model along the OBSERVED track of every real storm, with and
 * without the shear its real neighbors would have put on it, and compares the winds.
 *
 *   pip download --no-deps huracanpy && unzip huracanpy-*.whl     # ships an IBTrACS subset
 *   node migrate/validate_neighbors.mjs huracanpy/_data/_ibtracs_files/jtwc.csv [--years odd|even|all]
 *
 * The strength of the effect was measured in ERA5 (measure_neighbor_shear.py, even years),
 * not tuned here. Ranges are 95% intervals, resampling whole storms. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const at = process.argv.indexOf('--years'), years = at > 0 ? process.argv[at + 1] : 'all', root = resolve(import.meta.dirname, '..');
globalThis.window = globalThis; globalThis.SEEDSTORM_DATA = { base: '/data' };
globalThis.fetch = async (u) => new Response(await readFile(root + String(u).split('?')[0]));
const { loadMonth, airAt, oceanAt, bilinear } = await import(root + '/js/sim/era5.js'), { integrate, landFraction, shearFrom, MS_KT } = await import(root + '/js/sim/model.js');
const RAD = Math.PI / 180, wrap = (d) => ((d + 540) % 360) - 180, km = (p, q) => Math.hypot((p.lat - q.lat) * 111.195, wrap(p.lon - q.lon) * 111.195 * Math.cos(((p.lat + q.lat) / 2) * RAD)), mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

const T = new Map(), at6 = new Map();
for (const l of (await readFile(process.argv[2], 'utf8')).split('\n').slice(1)) {
  const [id, season, basin, time, lat, lon, , wind] = l.split(','); if (!wind || +lat <= 0 || +season < 1991 || +season > 2020) continue;
  const t = Date.parse(time.replace(' ', 'T') + 'Z'); if (t % 216e5) continue; const p = { id, t, lat: +lat, lon: +lon, v: +wind, basin };
  if (!T.has(id)) T.set(id, []); T.get(id).push(p); if (p.v >= 25) { if (!at6.has(t)) at6.set(t, []); at6.get(t).push(p); }
}
const groups = new Map();
for (const a of T.values()) {
  const i = a.findIndex((p) => p.v >= 35); if (i < 0) continue; const o = a.slice(i), d = new Date(o[0].t), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  if (m < 6 || y < 1991 || y > 2020 || o.length < 5 || !['NA', 'EP', 'WP', 'NI'].includes(o[0].basin) || (years === 'odd' && !(y % 2)) || (years === 'even' && y % 2)) continue;
  const k = `${y}_${m}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push({ o, start: (o[0].t - Date.UTC(y, m - 1, 1)) / 864e5 });
}
const rows = [];
for (const [k, list] of groups) {
  const env = await loadMonth(...k.split('_').map(Number));
  for (const { o, start } of list) {
    env.start = start; const path = [], end = Math.min(360, (o[o.length - 1].t - o[0].t) / 36e5);
    for (let h = 0; h <= end; h++) {
      const i = Math.floor(h / 6), a = o[i], b = o[Math.min(o.length - 1, i + 1)], g = o[Math.max(0, i - 1)], f = (h % 6) / 6; if (!a || a.t !== o[0].t + i * 216e5) break;
      const lat = a.lat + f * (b.lat - a.lat), lon = a.lon + f * wrap(b.lon - a.lon), w = airAt(env, start + h / 24, lat, lon), oc = oceanAt(env, lat, lon), mpi = bilinear(env.mpi.values, env.mpi.grid, lat, lon); if (!w || w.su !== w.su) break;
      let u = w.su, v = w.sv, near = 9999; for (const q of at6.get(a.t) || []) if (q.id !== a.id) { near = Math.min(near, km(q, { lat, lon })); const s = shearFrom(q, lat, lon); if (s) { u += s[0]; v += s[1]; } }
      const bg = Math.hypot(w.su, w.sv) * MS_KT;
      path.push({ hr: h, lat, lon, dir: 0, rh: w.rh, mpi: mpi === mpi ? mpi : 0, hm: oc.hm, gm: oc.gm, ut: Math.max(0.5, (km(b, g) * 1000) / Math.max(1, (b.t - g.t) / 1000)), lf: landFraction(env, lat, lon), near, bg, both: Math.max(bg, Math.hypot(u, v) * MS_KT) });
    }
    if (path.length < 49) continue;
    const [A, B] = ['bg', 'both'].map((k) => integrate(env, { lat: o[0].lat, lon: o[0].lon }, 15, { path: path.map((e) => ({ ...e, shear: e[k] })) }).track);
    for (const L of [48, 72, 96, 120]) { const p = o.find((q) => (q.t - o[0].t) / 36e5 === L); if (!p || L >= path.length) continue; const win = path.slice(L - 48, L), v = (t) => (L < t.length ? t[L].v : 15), hard = !(at6.get(p.t) || []).some((q) => q.id !== p.id && q.v < p.v && km(p, q) < 1500); rows.push({ id: p.id, near: Math.min(...win.map((e) => e.near)), add: mean(win.map((e) => e.both - e.bg)), hard, a: v(A) - p.v, b: v(B) - p.v }); }
  }
}
let z = 7; const rnd = () => (((z = (Math.imul(z ^ (z >>> 15), 2246822519) + 1013904223) | 0) >>> 0) / 4294967296);
console.log(`${years} years, winds at 48-120 h      cases   error kt, without -> with      bias kt, without -> with`);
const show = (name, R) => {
  const by = [...R.reduce((m, r) => m.set(r.id, [...(m.get(r.id) || []), r]), new Map()).values()], d = [];
  for (let k = 0; k < 500; k++) { let s = 0, n = 0; for (let j = 0; j < by.length; j++) for (const r of by[Math.floor(rnd() * by.length)]) { s += Math.abs(r.b) - Math.abs(r.a); n++; } d.push(s / n); } d.sort((x, y) => x - y);
  const e = (k) => mean(R.map((r) => Math.abs(r[k]))), m = (k) => mean(R.map((r) => r[k])).toFixed(1); console.log(name.padEnd(36), String(R.length).padStart(5), `   ${e('a').toFixed(1)} -> ${e('b').toFixed(1)}  (${(e('b') - e('a')).toFixed(1)}, ${d[12].toFixed(1)} to ${d[487].toFixed(1)})`.padEnd(38), `${m('a')} -> ${m('b')}`);
};
show('all storms', rows); show('no neighbor within 2000 km', rows.filter((r) => r.near > 2000)); show('neighbor within 1500 km', rows.filter((r) => r.near < 1500)); show('  and the weaker of the two', rows.filter((r) => r.near < 1500 && r.hard)); show('neighbor within 1000 km', rows.filter((r) => r.near < 1000)); show('neighbors add 4 kt or more', rows.filter((r) => r.add >= 4));
