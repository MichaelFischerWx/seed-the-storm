/* era5.js — fetch, decode and sample the committed ERA5 pack (data/).
 *
 * Tiles are gzip'd uint16, dequantised with per-tile vmin/vmax from
 * data/manifest.json (65535 = missing). Everything is same-origin, so a round
 * costs two ~1.3 MB wind tiles plus small change.
 *
 * Two newer sets are bytes rather than uint16, delta-coded so they gzip well:
 *   air/    daily shear vector (500 km mean) and 600 hPa humidity, 2 degrees
 *   ocean/  monthly mixed-layer depth and the stratification beneath it, 1 degree
 *
 * Point window.SEEDSTORM_DATA = { base: '…' } elsewhere to host the pack
 * somewhere else; a pack holding only some year-months works too, because the
 * dealer only ever draws from what the manifest lists.
 */
const CFG = (typeof window !== 'undefined' && window.SEEDSTORM_DATA) || {};
const BASE = CFG.base || 'data';
// Bump when the pack is regenerated: a cached manifest with new tiles would
// decode to garbage.
const DV = '?v=' + (CFG.version || '5');
const NAN = 0xffff;

export const pad2 = (n) => (n < 10 ? '0' : '') + n;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* GitHub Pages throws the odd transient 503; retry those, fail fast on 4xx. */
async function fetchOk(url, tries = 4, delay = 500) {
  for (let k = 1; ; k++) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
      const e = new Error(`HTTP ${r.status} for ${url}`); e.status = r.status; throw e;
    } catch (e) {
      const retry = !e.status || e.status >= 500 || e.status === 429;
      if (k >= tries || !retry) throw e;
      await sleep(delay * 2 ** (k - 1));
    }
  }
}

let manifestP = null;
export function loadManifest() {
  if (!manifestP) {
    manifestP = fetchOk(`${BASE}/manifest.json${DV}`).then((r) => r.json());
    manifestP.catch(() => { manifestP = null; });
  }
  return manifestP;
}

/* Decoded tiles are ~2.6 MB each. Keep a short LRU so a long session on a phone
 * does not grow until the OS discards the tab. */
const cache = new Map(), CAP = 14;
function cached(url, onBytes, unpack) {
  if (cache.has(url)) { const p = cache.get(url); cache.delete(url); cache.set(url, p); return p; }
  const p = fetchOk(url).then(async (r) => {
    const gz = r.body.pipeThrough(new TransformStream({ transform(c, ctl) { onBytes && onBytes(c.byteLength); ctl.enqueue(c); } }));
    return unpack(await new Response(gz.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  });
  p.catch(() => { if (cache.get(url) === p) cache.delete(url); });
  cache.set(url, p);
  while (cache.size > CAP) cache.delete(cache.keys().next().value);
  return p;
}

const decode = (url, vmin, vmax, onBytes) => cached(url, onBytes, (buf) => {
  const u16 = new Uint16Array(buf), out = new Float32Array(u16.length), k = (vmax - vmin) / 65534;
  for (let i = 0; i < u16.length; i++) out[i] = u16[i] === NAN ? NaN : vmin + u16[i] * k;
  return out;
});
/* Byte fields -> one interleaved RGBA block, so a sample touches one place in
 * memory and the same block can go straight to the GPU. */
const decodeBytes = (url, g, fields, onBytes) => cached(url, onBytes, (buf) => {
  const src = new Uint8Array(buf), { ny, nx } = g, st = ny * nx, frames = src.length / st / fields, data = new Uint8Array(frames * st * 4);
  for (let f = 0; f < fields; f++) for (let t = 0; t < frames; t++) {
    const a = (f * frames + t) * st, b = t * st * 4 + f;
    for (let i = 0; i < ny; i++) for (let j = 0, run = 0; j < nx; j++) { run = (run + src[a + i * nx + j]) & 255; const q = b + (i * nx + j) * 4; data[q] = i ? (run + data[q - nx * 4]) & 255 : run; }
  }
  return { data, frames, grid: g };
});

const daily = (man, f, key, cb) => {
  const t = man.daily[`${f}/${key}`]; if (!t) throw new Error(`no tile ${f}/${key}`);
  return decode(`${BASE}/${f}/${key}.bin.gz${DV}`, t.vmin, t.vmax, cb).then((values) => ({ values, nDays: t.nDays, grid: man.grid }));
};

/* Everything one round needs for a (year, month). onProgress gets 0..1. */
export async function loadMonth(year, month, onProgress) {
  const man = await loadManifest(), key = `${year}_${pad2(month)}`;
  let got = 0; const expect = 2 * 1.31e6 + 0.66e6;
  const cb = (n) => { got += n; onProgress && onProgress(Math.min(0.99, got / expect)); };
  const lm = man.landmask, sst = man.sst[pad2(month)], mpi = man.mpi[key];
  const [steeru, steerv, air, ocean, land, sstV, mpiV] = await Promise.all([
    daily(man, 'steeru', key, cb), daily(man, 'steerv', key, cb),
    decodeBytes(`${BASE}/air/${key}.bin.gz${DV}`, man.air.grid, 3, cb), decodeBytes(`${BASE}/ocean/${pad2(month)}.bin.gz${DV}`, man.grid, 2, cb),
    decode(`${BASE}/landmask.bin.gz${DV}`, lm.vmin, lm.vmax, cb),
    decode(`${BASE}/sst/${pad2(month)}.bin.gz${DV}`, sst.vmin, sst.vmax, cb),
    decode(`${BASE}/mpi/${key}.bin.gz${DV}`, mpi.vmin, mpi.vmax, cb),
  ]);
  onProgress && onProgress(1);
  return {
    year, month, nDays: steeru.nDays, steeru, steerv, air, ocean,
    land: { values: land, grid: lm.grid }, sst: { values: sstV, grid: man.grid }, mpi: { values: mpiV, grid: man.grid },
  };
}

/* Year-months present in the pack for a calendar month. */
export async function yearsFor(month) {
  const man = await loadManifest(), mm = pad2(month);
  return Object.keys(man.daily).filter((k) => k.startsWith('steeru/') && k.endsWith('_' + mm)).map((k) => +k.slice(7, 11)).sort((a, b) => a - b);
}

let climoP = null;
export function loadClimo() {
  if (!climoP) climoP = fetchOk(`${BASE}/climo.json${DV}`).then((r) => r.json()).catch(() => { climoP = null; return null; });
  return climoP;
}

/* NaN-safe bilinear sample of one ny*nx frame starting at `off`. Longitude wraps
 * on global grids so W. Pacific storms can cross the date line. */
export function bilinear(values, g, lat, lon, off = 0) {
  const fi = (lat - g.lat0) / g.dlat; let fj = (lon - g.lon0) / g.dlon;
  if (fi < 0 || fi > g.ny - 1) return NaN;
  const n = g.nx; fj = ((fj % n) + n) % n;
  const i0 = fi | 0, i1 = i0 < g.ny - 1 ? i0 + 1 : i0, j0 = fj | 0, j1 = j0 + 1 < n ? j0 + 1 : 0;
  const di = fi - i0, dj = fj - j0;
  const a = values[off + i0 * n + j0], b = values[off + i0 * n + j1], c = values[off + i1 * n + j0], d = values[off + i1 * n + j1];
  const s = (a * (1 - dj) + b * dj) * (1 - di) + (c * (1 - dj) + d * dj) * di;
  if (s === s) return s;
  let t = 0, m = 0; for (const x of [a, b, c, d]) if (x === x) { t += x; m++; }
  return m ? t / m : NaN;
}

/* Where a point falls between grid cells: four corner indices, four weights. */
const I = new Int32Array(4), W4 = new Float64Array(4);
function corners(g, lat, lon) {
  const fi = (lat - g.lat0) / g.dlat, n = g.nx; if (!(fi >= 0 && fi <= g.ny - 1)) return false;
  const fj = ((((lon - g.lon0) / g.dlon) % n) + n) % n, i0 = fi | 0, i1 = i0 < g.ny - 1 ? i0 + 1 : i0, j0 = fj | 0, j1 = j0 + 1 < n ? j0 + 1 : 0, di = fi - i0, dj = fj - j0;
  I[0] = i0 * n + j0; I[1] = i0 * n + j1; I[2] = i1 * n + j0; I[3] = i1 * n + j1;
  W4[0] = (1 - di) * (1 - dj); W4[1] = (1 - di) * dj; W4[2] = di * (1 - dj); W4[3] = di * dj; return true;
}
const between = (day, n) => { const d = day < 0 ? 0 : day > n - 1 ? n - 1 : day, a = d | 0; return [a, a < n - 1 ? a + 1 : a, d - a]; };

/* Deep-layer steering wind (m/s) at a fractional day, or null off the grid. */
export function steerAt(env, day, lat, lon) {
  const g = env.steeru.grid; if (!corners(g, lat, lon)) return null;
  const [a, b, w] = between(day, env.nDays), st = g.ny * g.nx, U = env.steeru.values, V = env.steerv.values; let u = 0, v = 0;
  for (let k = 0; k < 4; k++) { const p = a * st + I[k], q = b * st + I[k], c = W4[k]; u += c * (U[p] * (1 - w) + U[q] * w); v += c * (V[p] * (1 - w) + V[q] * w); }
  return u === u && v === v ? [u, v] : null;
}
/* The air around a storm: shear vector (m/s) and humidity (%) at 600 hPa. */
export function airAt(env, day, lat, lon) {
  const A = env.air, g = A.grid; if (!corners(g, Math.max(0, Math.min(60, lat)), lon)) return { su: 0, sv: 0, rh: 60 };
  const [a, b, w] = between(day, A.frames), st = g.ny * g.nx * 4, D = A.data; let su = 0, sv = 0, rh = 0;
  for (let k = 0; k < 4; k++) { const p = a * st + I[k] * 4, q = b * st + I[k] * 4, c = W4[k], x = c * (1 - w), y = c * w; su += x * D[p] + y * D[q]; sv += x * D[p + 1] + y * D[q + 1]; rh += x * D[p + 2] + y * D[q + 2]; }
  return { su: su / 2 - 64, sv: sv / 2 - 64, rh: rh / 2.5 };
}
/* Climatological upper ocean: mixed-layer depth (m) and how fast the water
 * cools beneath it (K per 100 m). */
export function oceanAt(env, lat, lon) {
  const O = env.ocean; if (!corners(O.grid, lat, lon)) return { hm: 30, gm: 6 };
  let hm = 0, gm = 0; for (let k = 0; k < 4; k++) { hm += W4[k] * O.data[I[k] * 4]; gm += W4[k] * O.data[I[k] * 4 + 1]; }
  return { hm, gm: gm / 10 };
}
