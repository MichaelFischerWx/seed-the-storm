/* era5.js — fetch, decode and sample the committed ERA5 pack (data/).
 *
 * Tiles are gzip'd uint16, dequantised with per-tile vmin/vmax from
 * data/manifest.json (65535 = missing). Everything is same-origin, so a round
 * costs three ~1.3 MB tiles plus small change.
 *
 * Point window.SEEDSTORM_DATA = { base: '…' } elsewhere to host the pack
 * somewhere else; a pack holding only some year-months works too, because the
 * dealer only ever draws from what the manifest lists.
 */
const CFG = (typeof window !== 'undefined' && window.SEEDSTORM_DATA) || {};
const BASE = CFG.base || 'data';
// Bump when the pack is regenerated: a cached manifest with new tiles would
// decode to garbage.
const DV = '?v=' + (CFG.version || '4');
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
function decode(url, vmin, vmax, onBytes) {
  if (cache.has(url)) { const p = cache.get(url); cache.delete(url); cache.set(url, p); return p; }
  const p = fetchOk(url).then(async (r) => {
    const gz = r.body.pipeThrough(new TransformStream({ transform(c, ctl) { onBytes && onBytes(c.byteLength); ctl.enqueue(c); } }));
    const u16 = new Uint16Array(await new Response(gz.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const out = new Float32Array(u16.length), k = (vmax - vmin) / 65534;
    for (let i = 0; i < u16.length; i++) out[i] = u16[i] === NAN ? NaN : vmin + u16[i] * k;
    return out;
  });
  p.catch(() => { if (cache.get(url) === p) cache.delete(url); });
  cache.set(url, p);
  while (cache.size > CAP) cache.delete(cache.keys().next().value);
  return p;
}

const daily = (man, f, key, cb) => {
  const t = man.daily[`${f}/${key}`]; if (!t) throw new Error(`no tile ${f}/${key}`);
  return decode(`${BASE}/${f}/${key}.bin.gz${DV}`, t.vmin, t.vmax, cb).then((values) => ({ values, nDays: t.nDays, grid: man.grid }));
};

/* Everything one round needs for a (year, month). onProgress gets 0..1. */
export async function loadMonth(year, month, onProgress) {
  const man = await loadManifest(), key = `${year}_${pad2(month)}`;
  let got = 0; const expect = 3 * 1.31e6 + 0.42e6;
  const cb = (n) => { got += n; onProgress && onProgress(Math.min(0.99, got / expect)); };
  const lm = man.landmask, sst = man.sst[pad2(month)], mpi = man.mpi[key];
  const [steeru, steerv, shear, land, sstV, mpiV] = await Promise.all([
    daily(man, 'steeru', key, cb), daily(man, 'steerv', key, cb), daily(man, 'shear', key, cb),
    decode(`${BASE}/landmask.bin.gz${DV}`, lm.vmin, lm.vmax, cb),
    decode(`${BASE}/sst/${pad2(month)}.bin.gz${DV}`, sst.vmin, sst.vmax, cb),
    decode(`${BASE}/mpi/${key}.bin.gz${DV}`, mpi.vmin, mpi.vmax, cb),
  ]);
  onProgress && onProgress(1);
  return {
    year, month, nDays: shear.nDays, steeru, steerv, shear,
    land: { values: land, grid: lm.grid }, sst: { values: sstV, grid: man.grid }, mpi: { values: mpiV, grid: man.grid },
  };
}

/* Year-months present in the pack for a calendar month. */
export async function yearsFor(month) {
  const man = await loadManifest(), mm = pad2(month);
  return Object.keys(man.daily).filter((k) => k.startsWith('shear/') && k.endsWith('_' + mm)).map((k) => +k.slice(6, 10)).sort((a, b) => a - b);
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

/* Sample a daily field at a fractional day index. */
export function sampleTime(f, day, lat, lon) {
  const last = f.nDays - 1, d = day < 0 ? 0 : day > last ? last : day, d0 = d | 0, w = d - d0, st = f.grid.ny * f.grid.nx;
  const a = bilinear(f.values, f.grid, lat, lon, d0 * st);
  if (w === 0) return a;
  const b = bilinear(f.values, f.grid, lat, lon, (d0 < last ? d0 + 1 : d0) * st);
  return a !== a ? b : b !== b ? a : a * (1 - w) + b * w;
}
