/* model.js — the storm model: where a storm goes and how strong it gets.
 *
 * Track      Beta-and-advection. The storm rides the deep-layer wind (a weighted
 *            mean of 850-200 hPa, heaviest at 700) plus a westward beta drift that
 *            fades toward the mid-latitudes.
 * Intensity  FAST (Emanuel 2017, Nat. Hazards 88, 779-796): two coupled equations,
 *            one for the wind V, one for the moisture of the storm's core m (0..1).
 *              dV/dt = Ck/2h · [ αβ·Vp²·m³ − (1 − γm³)·V² ]
 *              dm/dt = Ck/2h · [ (1 − m)·V − χ·S·m ]
 *            Heat from the sea (Vp, potential intensity) drives the wind. Shear S
 *            flushes the core with outside air, and χ says how dry that air is, so
 *            shear and dry air hurt most together. Extreme shear tears a storm open
 *            even in moist air (dryness()). α is the ocean's reply: a storm
 *            that is strong, slow, or over a thin warm layer stirs up cold water
 *            and chokes its own supply (Schade and Emanuel 1999).
 *            Over land the wind decays instead (Kaplan and DeMaria 1995).
 * Eyewall    A storm that holds 100 kt in low shear sooner or later grows a second
 *            ring of thunderstorms, which starves the first and takes its place. The
 *            wind dips and usually comes back. When it starts is drawn from the
 *            storm's birthplace; how often and how deep is matched to best tracks.
 * Neighbors  Storms within 1400 km swing each other around. Each also shears the
 *            others: its winds turn one way near the sea and the other way aloft. And
 *            a storm crossing the cold water another left behind finds less heat.
 *
 * The equations, α, h, ε and κ follow the paper, which uses a constant χ. Here χ
 * varies with humidity. The other constants were fitted to IBTrACS storms from even
 * years and checked on odd years; see migrate/validate_model.mjs. Winds in here are
 * m/s, outside kt.
 *
 * Deterministic on purpose: the same seeds always grow the same storms, so a daily
 * puzzle is fair and a shared link replays exactly.
 */
import { bilinear, steerAt, airAt, oceanAt } from './era5.js';

export const MS_KT = 1.94384;
export const RACE_DAYS = 15;                 // one race = 15 days, so one month tile is enough
const RAD = Math.PI / 180, DEG_M = 111195;

// Track: beta drift, m/s, easing off between 15 and 35 N.
const DRIFT_U = -1.8, DRIFT_EASE = 0.85, DRIFT_V = 0.3;
const TRACK_DT = 3;                          // h; the winds are daily, so this is plenty

// Intensity.
const RATE = (1.05e-3 / (2 * 1400)) * 3600;   // Ck / 2h, per (m/s) per hour
const EPS = 0.33, KAP = 0.1, HEAT = 1 - EPS - KAP;
const PI_SCALE = 1.35;                       // the pack's potential intensity -> the model's Vp
const VENT = 1.55, RH_REF = 0.6;             // χ at 60% humidity; scales with the saturation deficit
const SHEAR_FLOOR = 1.6;                     // m/s; no storm sits in perfectly still air
const TORN = 0.33, TORN_FROM = 22, TORN_BY = 48;   // shear (kt) that tears a storm open however moist the air: see dryness()
const START_KT = 35, START_TREND = 0.3;      // a just-named storm, strengthening slowly (kt, kt/h)
const LAND = 0.085, V_LAND = 13.35 / MS_KT;
// Rougher ground slows the surface wind by about a tenth, on top of the decay.
const friction = (lf) => { const t = Math.max(0, Math.min(1, (lf - 0.3) / 0.4)); return 1 - 0.1 * t * t * (3 - 2 * t); };
const V_DEAD = 15, ACE_MIN = 34;

// Eyewall replacement. In best tracks 27% of storms that reach 115 kt weaken by 10 kt
// or more over open water and then win it back. Without this the model gives 16%, with
// it 29%.
const ERC_KT = 100, ERC_SHEAR = 20;          // it takes a hurricane this strong, in shear below this
const ERC_WAIT = [20, 60], ERC_HOURS = 36;   // h of such conditions before one starts; how long it lasts
const ERC_DEPTH = 0.35;                      // share of the heat supply lost at the worst moment

// Neighbors. The push is what real storms with one close neighbor did beyond what the
// wind around them explains: 3.6 m/s at 300-700 km, 2.1 at 700-1000, 0.6 at 1000-1300,
// nothing clear beyond. The wake is the ERA5 sea-surface cooling behind 3,800 storm-days.
const REACH = 1400, PUSH = 1.5, MERGE = 250; // km, m/s at 870 km for a 65-kt neighbor, km
// The shear is what ERA5 shows around real storms: 12 kt clockwise and 5 kt outward at
// 600 km from a 65-kt storm. Inside 700 km it is mostly the storm's own low-level swirl,
// farther out mostly its outflow. With it, storms run along the observed tracks of real
// ones with a neighbor inside 1500 km end up 2.5 kt too strong instead of 7.7. It only
// ever adds: real storms gain nothing where it opposes the background. See
// migrate/measure_neighbor_shear.py and validate_neighbors.mjs.
const SWIRL = [6.3, 1100, 1.32], OUTFLOW = [2.5, 975, 1.5], SHEAR_REACH = 2000;   // m/s, km, how fast it fades; km
const WAKE_REACH = 700, WAKE_K = 2.2, WAKE_DAYS = 12, PI_PER_K = 0.146;   // km, K, days to fade, share of Vp lost per K

/* Fraction of the inner core (0.9 deg) over land: felt over an area, not at a point. */
const CORE_R = 0.9;
const CORE = (() => {
  const p = [[0, 0, 1]];
  for (const [f, w] of [[0.5, 0.6], [1, 1]]) for (let k = 0; k < 8; k++) { const a = (k / 8) * 2 * Math.PI; p.push([f * CORE_R * Math.cos(a), f * CORE_R * Math.sin(a), w]); }
  return p;
})();
/* 1-degree map of "any land within about 2 degrees", so open ocean costs nothing. */
const nearLand = new WeakMap();
function coastMap(land) {
  let m = nearLand.get(land.values); if (m) return m;
  const g = land.grid, raw = new Uint8Array(60 * 360); m = new Uint8Array(60 * 360);
  for (let i = 0; i < g.ny; i++) { const r = Math.min(59, Math.max(0, Math.floor(g.lat0 + i * g.dlat))); for (let j = 0; j < g.nx; j++) if (land.values[i * g.nx + j] > 0.01) raw[r * 360 + (((Math.floor(g.lon0 + j * g.dlon) + 180) % 360) + 360) % 360] = 1; }
  for (let r = 0; r < 60; r++) for (let c = 0; c < 360; c++) if (raw[r * 360 + c]) for (let a = -2; a <= 2; a++) for (let b = -3; b <= 3; b++) { const y = r + a; if (y >= 0 && y < 60) m[y * 360 + ((c + b + 360) % 360)] = 1; }
  nearLand.set(land.values, m); return m;
}
export function landFraction(env, lat, lon) {
  const r = Math.floor(lat); if (r >= 0 && r < 60 && !coastMap(env.land)[r * 360 + (((Math.floor(lon) + 180) % 360) + 360) % 360]) return 0;
  const c = Math.max(0.2, Math.cos(lat * RAD)); let s = 0, w = 0;
  for (const [dx, dy, k] of CORE) { const v = bilinear(env.land.values, env.land.grid, lat + dy, lon + dx / c); if (v === v) { s += k * v; w += k; } }
  return w ? s / w : 0;
}

// ---- track -------------------------------------------------------------------
/* Storm motion in m/s: [east, north]. */
function motion(env, day, lat, lon, near) {
  const s = steerAt(env, day, lat, lon); if (!s) return null;
  const m = [s[0] + DRIFT_U + DRIFT_EASE * Math.max(0, Math.min(1, (lat - 15) / 20)), s[1] + DRIFT_V];
  if (near) for (const q of near) { const p = pushFrom(q, lat, lon); if (p) { m[0] += p[0]; m[1] += p[1]; } }
  return m;
}
const wrap = (d) => ((d + 540) % 360) - 180;
/* East and north offset in km from q to a point. */
const offset = (q, lat, lon) => [wrap(lon - q.lon) * 111.195 * Math.cos(((lat + q.lat) / 2) * RAD), (lat - q.lat) * 111.195];
/* The flow a neighbor drives at a point: counter-clockwise around it, m/s. */
function pushFrom(q, lat, lon) {
  if (Math.abs(lat - q.lat) > 13) return null;
  const [x, y] = offset(q, lat, lon), d = Math.hypot(x, y); if (d >= REACH || d < 1) return null;
  const r = Math.max(350, d), t = Math.min(1, (REACH - r) / 500), p = PUSH * Math.pow(870 / r, 1.6) * t * t * (3 - 2 * t) * Math.max(0.5, Math.min(1.7, Math.pow(q.v / 65, 0.6)));
  return [(-y / d) * p, (x / d) * p];
}
/* The 200-850 hPa shear a neighbor puts on a point, m/s: clockwise around it and
 * away from it. */
export function shearFrom(q, lat, lon) {
  if (Math.abs(lat - q.lat) > 18) return null;
  const [x, y] = offset(q, lat, lon), d = Math.hypot(x, y); if (d >= SHEAR_REACH || d < 1) return null;
  const t = Math.min(1, (SHEAR_REACH - d) / 500), g = Math.sqrt((q.v / 65) * Math.min(1, d / 500)) * t * t * (3 - 2 * t), at = ([a, r, p]) => a * g * Math.exp(-Math.pow(Math.max(0, d - 600) / r, p));
  const c = at(SWIRL), o = at(OUTFLOW); return [(o * x + c * y) / d, (o * y - c * x) / d];
}
const degPerHour = (m, lat) => [(m[1] * 3600) / DEG_M, (m[0] * 3600) / (DEG_M * Math.max(0.1, Math.cos(lat * RAD)))];
/* Current motion as { kt, dir } with dir in compass degrees (toward). near: other
 * storms as [{ lat, lon, v }]. */
export function headingAt(env, day, lat, lon, near) {
  const m = motion(env, day, lat, lon, near); return m && { kt: Math.hypot(m[0], m[1]) * MS_KT, dir: (Math.atan2(m[0], m[1]) / RAD + 360) % 360 };
}

// ---- intensity ---------------------------------------------------------------
/* Conditions the equations see. All plain numbers:
 *   mpi kt · shear kt · rh % · hm m · gm K/100 m · ut m/s (forward speed) · lf 0..1 */
const ease = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/* How dry the air is that reaches the core. Strong shear tilts a storm until its top
 * slides off its center, and then even moist surroundings cannot keep the core sealed. */
const dryness = (e) => Math.max(0.02, 1 - e.rh / 100, TORN * ease(TORN_FROM, TORN_BY, e.shear));
const vent = (e) => VENT * dryness(e) / (1 - RH_REF) * Math.hypot(e.shear / MS_KT, SHEAR_FLOOR);
/* Ventilation index: how hard outside air works against a storm here, relative to
 * the ocean's push (Tang and Emanuel 2012). Below about 0.1 is friendly. */
export const ventilation = (e) => vent(e) / Math.max(5, (e.mpi / MS_KT) * PI_SCALE);
/* How much of the ocean's heat survives the storm's own stirring (0.13..1). */
function oceanFactor(v, vp, e) {
  const a = 1 - 0.87 * Math.exp(-0.01 * Math.pow(Math.max(0.5, e.gm), -0.4) * e.hm * e.ut * vp / Math.max(v, 3));
  return e.noWake ? Math.max(0.85, a) : a;                   // the limits were scaled with ordinary ocean cooling already in them, so taking all of it away would count it twice
}
export const wake = (kt, e) => oceanFactor(kt / MS_KT, (e.mpi / MS_KT) * PI_SCALE, e);

function tendency(v, m, e, chiS) {
  const vp = (e.mpi / MS_KT) * PI_SCALE, a = oceanFactor(v, vp, e), m3 = m * m * m, w = 1 - e.lf;
  const sea = RATE * (a * HEAT * vp * vp * m3 * (e.erc >= 0 ? 1 - ERC_DEPTH * Math.sin(Math.PI * e.erc) ** 2 : 1) - (1 - (EPS + a * KAP) * m3) * v * v);
  return [w * sea + e.lf * Math.min(0, -LAND * (v - V_LAND)), RATE * (w * (1 - m) * v - chiS * m)];
}
/* One step of `h` hours (Heun). s: { v kt, m }; a and b are the conditions now and
 * at the end of the step. Returns a new state. */
export function step(s, a, b = a, h = 1) {
  const v = s.v / MS_KT, k = tendency(v, s.m, a, vent(a)), l = tendency(Math.max(2, v + k[0] * h), Math.max(0.02, Math.min(1, s.m + k[1] * h)), b, vent(b));
  return { v: Math.max(4, v + Math.max(-15, Math.min(15, (k[0] + l[0]) / 2)) * h) * MS_KT, m: Math.max(0.02, Math.min(1, s.m + ((k[1] + l[1]) / 2) * h)) };
}
/* Core moisture that puts a storm on the given trend (kt/h) right now. */
export function startMoisture(kt, e, trend = START_TREND) {
  const v = kt / MS_KT, vp = (e.mpi / MS_KT) * PI_SCALE, a = oceanFactor(v, vp, e);
  return Math.max(0.05, Math.min(1, Math.cbrt((v * v + trend / MS_KT / RATE) / Math.max(1, a * HEAT * vp * vp + (EPS + a * KAP) * v * v))));
}
/* Where the wind settles if nothing changes (kt), or 0 if the storm cannot last. */
export function steadyState(e) {
  const vp = (e.mpi / MS_KT) * PI_SCALE, c = vent(e); let v = vp;
  for (let k = 0; k < 60; k++) { const a = oceanFactor(v, vp, e), m = v / (v + c), m3 = m * m * m, n = vp * Math.sqrt((a * HEAT * m3) / (1 - (EPS + a * KAP) * m3)); if (n < 5) return 0; if (Math.abs(n - v) < 0.05) { v = n; break; } v = (v + n) / 2; }
  return v * MS_KT < 20 ? 0 : v * MS_KT;
}

/* Pacific coast of the Americas, lon as a function of lat. West of it an
 * Atlantic storm has changed basins and stops counting. */
const PAC = [[7, -81], [10, -84], [12, -87], [14, -89], [16, -92], [18, -95], [20, -100], [22, -105], [25, -110]];
export function pacCoast(lat) {
  if (lat <= PAC[0][0]) return PAC[0][1];
  for (let k = 1; k < PAC.length; k++) if (lat <= PAC[k][0]) { const f = (lat - PAC[k - 1][0]) / (PAC[k][0] - PAC[k - 1][0]); return PAC[k - 1][1] + f * (PAC[k][1] - PAC[k - 1][1]); }
  return PAC[PAC.length - 1][1];
}

/* A repeatable random number in 0..1 for the k-th draw of a storm born at a seed. */
export function draw(seed, k) {
  let h = Math.imul(Math.round(seed.lat * 1000) + 7919 * (k + 1), 73856093) ^ Math.imul(Math.round(seed.lon * 1000), 19349663);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
const ercWait = (seed, k) => ERC_WAIT[0] + (ERC_WAIT[1] - ERC_WAIT[0]) * draw(seed, k);

/* Where the winds alone would carry a storm: [{ lat, lon }] every hour, for as long as it
 * stays in the tropics. A lone storm's path does not depend on its strength, so this is
 * the path integrate() gives, without saying how long the storm lasts. */
export function drift(env, seed, hours = 120) {
  const out = [{ hr: 0, lat: seed.lat, lon: seed.lon }]; let { lat, lon } = seed, d = null;
  for (let hr = 0; hr < hours; hr++) {
    if (env.atlantic && lat >= 6 && lat <= 28 && lon < pacCoast(lat)) break;
    if (hr % TRACK_DT === 0) { const day = env.start + hr / 24, h = TRACK_DT / 2, a = motion(env, day, lat, lon), p = a && degPerHour(a, lat), b = p && motion(env, day + h / 24, lat + p[0] * h, lon + p[1] * h); d = b && degPerHour(b, lat + p[0] * h); }
    if (!d || lat + d[0] > 58 || lat + d[0] < 0) break; lat += d[0]; lon += d[1]; out.push({ hr: hr + 1, lat, lon });
  }
  return out;
}

/* One storm being grown hour by hour. `rest`: the other storms on the same ocean. */
class Run {
  constructor(env, seed, what) {
    Object.assign(this, { env, seed, what, lat: seed.lat, lon: seed.lon, s: { v: START_KT, m: 0 }, track: [], ace: 0, peakV: 0, peakHr: 0, end: '', drift: null, here: null, clock: 0, erc: -1, cycles: 0 });
  }
  /* The weather at the storm's center. A replay reads it off the original track. */
  look(hr, rest, near) {
    const { env, lat, lon, what } = this, old = what && what.path && what.path[hr]; let e;
    if (old) { e = { ...old }; delete e.erc; } else {
      const day = env.start + hr / 24, a = airAt(env, day, lat, lon), o = oceanAt(env, lat, lon), mpi = bilinear(env.mpi.values, env.mpi.grid, lat, lon);
      e = { hr, lat, lon, shear: Math.hypot(a.su, a.sv) * MS_KT, dir: Math.atan2(a.sv, a.su), rh: a.rh, mpi: mpi === mpi ? mpi : 0, hm: o.hm, gm: o.gm, ut: 5, lf: landFraction(env, lat, lon) };
      if (near) this.tear(e, a, near); if (rest) this.chill(e, rest);
    }
    if (what) { if (what.calm) e.shear = Math.min(e.shear, 5); if (what.moist) e.rh = Math.max(e.rh, 80); if (what.noWake) e.noWake = true; }
    if (this.erc >= 0) e.erc = Math.min(1, this.erc / ERC_HOURS);
    return e;
  }
  /* Shear the other storms add to the background's. `torn` is the share of the one that
   * adds the most. */
  tear(e, a, near) {
    let u = a.su, v = a.sv, top = 0, all = 0, by = -1;
    for (const q of near) { const s = shearFrom(q, e.lat, e.lon); if (!s) continue; u += s[0]; v += s[1]; const k = s[0] * a.su + s[1] * a.sv + s[0] * s[0] + s[1] * s[1]; if (k > 0) all += k; if (k > top) { top = k; by = q.id; } }
    const add = Math.hypot(u, v) * MS_KT - e.shear; if (add > 0 && by >= 0) { e.shear += add; e.dir = Math.atan2(v, u); e.torn = (add * top) / all; e.tornBy = by; }
  }
  /* Cold water other storms left here, in K, and what it takes off the fuel. */
  chill(e, rest) {
    if (e.hr % TRACK_DT) { if (!this.cold) return; } else {
      this.cold = null; let top = 0.05;
      for (const q of rest) for (let h = Math.min(e.hr - 6, q.track.length - 1); h >= 0; h -= TRACK_DT) {
        const p = q.track[h]; if (Math.abs(p.lat - e.lat) > 6.3 || p.lf > 0.1) continue;
        const [x, y] = offset(p, e.lat, e.lon), d = Math.hypot(x, y); if (d >= WAKE_REACH) continue;
        const age = (e.hr - h) / 24, k = WAKE_K * (1 - wake(p.v, p)) * Math.exp(-Math.pow(d / 420, 1.4)) * Math.min(1, 0.45 + age / 2.7) * Math.exp(-age / WAKE_DAYS);
        if (k > top) { top = k; this.cold = { k, by: q.id }; }
      }
      if (!this.cold) return;
    }
    e.chill = this.cold.k; e.chillBy = this.cold.by; e.mpi *= Math.max(0.3, 1 - PI_PER_K * this.cold.k);
  }
  /* Hours of strong, steady conditions add up until the storm grows a second eyewall. */
  eyewall(e) {
    if (this.erc >= 0) { if (++this.erc > ERC_HOURS) this.erc = -1; return; }
    if (e.v >= ERC_KT && e.shear < ERC_SHEAR && e.lf < 0.05) this.clock++; else this.clock = Math.max(0, this.clock - 0.5);
    if (this.clock >= ercWait(this.seed, this.cycles)) { this.erc = 0; this.clock = 0; this.cycles++; }
  }
  /* Everything that happens in hour `hr`. near: where the others are right now. */
  hour(hr, rest, near) {
    const { env, s } = this, path = this.what && this.what.path; let { lat, lon } = this;
    if (env.atlantic && lat >= 6 && lat <= 28 && lon < pacCoast(lat)) { this.end = 'left-basin'; return; }
    if (hr % TRACK_DT === 0 || (path && hr === path.length - 1)) {
      const day = env.start + hr / 24, a = motion(env, day, lat, lon, near), p = a && degPerHour(a, lat), h = TRACK_DT / 2, b = p && motion(env, day + h / 24, lat + p[0] * h, lon + p[1] * h, near);
      if (b) { this.drift = degPerHour(b, lat + p[0] * h); this.drift.ms = Math.hypot(b[0], b[1]); } else this.drift = null;
      this.pair = null; if (near && p) for (const q of near) for (const f of [pushFrom(q, lat, lon), pushFrom(q, lat + p[0] * h, lon + p[1] * h)]) { const k = f && Math.hypot(f[0], f[1]); if (k && !(this.pair && this.pair.k > k)) this.pair = { k, by: q.id }; }
    }
    const e = this.here || this.look(hr, rest, near), old = path && path[hr], d = this.drift; if (old) e.ut = old.ut; else if (d) e.ut = Math.max(0.5, d.ms);
    if (hr === 0) s.m = startMoisture(s.v, e);
    if (this.pair) { e.push = this.pair.k; e.pushBy = this.pair.by; }
    e.v = s.v * friction(e.lf); e.m = s.m; e.land = e.lf >= 0.5; this.track.push(e);
    if (hr % 6 === 0 && e.v >= ACE_MIN) this.ace += e.v * e.v;
    if (e.v > this.peakV) { this.peakV = e.v; this.peakHr = hr; }
    const next = path && path[hr + 1];
    if (!next && (!d || lat + d[0] > 58 || lat + d[0] < 0)) { this.end = 'left-map'; return; }
    this.lat = next ? next.lat : lat + d[0]; this.lon = next ? next.lon : lon + d[1];
    this.eyewall(e); this.here = this.look(hr + 1, rest, near); this.here.ut = e.ut;
    this.s = step(s, e, this.here);
    if (this.s.v < V_DEAD) this.end = 'dissipated';
  }
  result() { const { seed, track, peakV, peakHr, cycles } = this; return { seed, track, ace: this.ace / 1e4, peakV, peakHr, cycles, end: this.end || 'horizon', into: this.into }; }
}

/* env: a month from loadMonth plus { start } (day index of hour 0) and
 * { atlantic } (stop at the Pacific coast). Grows one storm alone on the ocean and
 * returns its hourly track.
 *
 * what: a replay with one thing changed, { calm, moist, noWake }, down the `path`
 * of an earlier track. */
export function integrate(env, seed, days = RACE_DAYS, what = null) {
  const r = new Run(env, seed, what);
  for (let hr = 0; hr <= days * 24 && !r.end; hr++) r.hour(hr);
  return r.result();
}

/* Grows several storms together. They steer each other, cross each other's cold
 * water, and the weaker of two that meet is absorbed. A storm nobody comes near ends
 * up exactly as integrate() would leave it. Results come back in the order given. */
export function grow(env, seeds, days = RACE_DAYS) {
  // Work in a fixed order, so a shared link need not remember the original one.
  const runs = seeds.map((seed, id) => Object.assign(new Run(env, seed, null), { id })), all = [...runs].sort((a, b) => a.seed.lon - b.seed.lon || a.seed.lat - b.seed.lat);
  for (const r of all) r.rest = all.filter((q) => q !== r);
  for (let hr = 0; hr <= days * 24; hr++) {
    const live = all.filter((r) => !r.end); if (!live.length) break;
    const now = live.map((r) => ({ id: r.id, lat: r.lat, lon: r.lon, v: r.s.v, r }));
    for (const r of live) r.hour(hr, r.rest, now.filter((q) => q.r !== r));
    for (const a of live) for (const b of live) if (a !== b && !a.end && !b.end && a.s.v <= b.s.v && Math.hypot(...offset(a, b.lat, b.lon)) < MERGE) { a.end = 'merged'; a.into = b.id; }
  }
  return runs.map((r) => ({ ...r.result(), met: r.track.some((p) => p.push || p.chill || p.torn) || r.end === 'merged' }));
}

/* The same storm on the same path with one thing changed at a time: what was
 * holding it back? Peaks in kt. Alone: without the other storms, wherever that takes it. */
export function whatIf(env, s) {
  const run = (w) => integrate(env, s.seed, RACE_DAYS, { ...w, path: s.track }).peakV;
  return { calm: run({ calm: 1 }), moist: run({ moist: 1 }), noWake: run({ noWake: 1 }), alone: s.met ? integrate(env, s.seed).peakV : null };
}

/* Best-track winds are reported to the nearest 5 kt; so are ours. */
export const kt5 = (v) => Math.round(v / 5) * 5;
export const CAT_MIN = [0, 34, 64, 83, 96, 113, 137];
export function catIndex(v) { v = kt5(v); let c = 0; for (let k = 1; k < CAT_MIN.length; k++) if (v >= CAT_MIN[k]) c = k; return c; }   // 0 TD, 1 TS, 2..6 = Cat 1..5
export const CAT_SHORT = ['TD', 'TS', '1', '2', '3', '4', '5'];
export const CAT_NAME = ['Tropical depression', 'Tropical storm', 'Category 1', 'Category 2', 'Category 3', 'Category 4', 'Category 5'];
