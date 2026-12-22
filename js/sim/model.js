/* model.js — the storm model: where a storm goes and how strong it gets.
 *
 * Track      Beta-and-advection. The storm rides a blend of the 850 and 200 hPa
 *            winds plus a small westward beta drift.
 * Intensity  FAST (Emanuel 2017, Nat. Hazards 88, 779-796): two coupled equations,
 *            one for the wind V, one for the moisture of the storm's core m (0..1).
 *              dV/dt = Ck/2h · [ αβ·Vp²·m³ − (1 − γm³)·V² ]
 *              dm/dt = Ck/2h · [ (1 − m)·V − χ·S·m ]
 *            Heat from the sea (Vp, potential intensity) drives the wind. Shear S
 *            flushes the core with outside air, and χ says how dry that air is, so
 *            shear and dry air hurt most together. α is the ocean's reply: a storm
 *            that is strong, slow, or over a thin warm layer stirs up cold water
 *            and chokes its own supply (Schade and Emanuel 1999).
 *            Over land the wind decays instead (Kaplan and DeMaria 1995).
 *
 * The equations, α, h, ε and κ follow the paper, which uses a constant χ of 2.2.
 * Here χ varies with humidity and passes through 2.2 at 60%. The other constants
 * were fitted to IBTrACS storms from even years and checked on odd years; see
 * migrate/validate_model.mjs. Winds in here are m/s, outside kt.
 *
 * Deterministic on purpose: the same seed always grows the same storm, so a daily
 * puzzle is fair and a shared link replays exactly.
 */
import { bilinear, steerAt, airAt, oceanAt } from './era5.js';

export const MS_KT = 1.94384;
export const RACE_DAYS = 15;                 // one race = 15 days, so one month tile is enough
const RAD = Math.PI / 180, DEG_M = 111195;

// Track. The pack's steering is 0.75·V850 + 0.25·V200; the best fit to real tracks
// wants a little less of the upper wind, which the shear vector lets us take back.
const UPPER = 0.19 - 0.25, DRIFT = 1.17, DRIFT_U = DRIFT * Math.sin(280 * RAD), DRIFT_V = DRIFT * Math.cos(280 * RAD);
const TRACK_DT = 3;                          // h; the winds are daily, so this is plenty

// Intensity.
const RATE = (1.1e-3 / (2 * 1400)) * 3600;   // Ck / 2h, per (m/s) per hour
const EPS = 0.33, KAP = 0.1, HEAT = 1 - EPS - KAP;
const PI_SCALE = 1.3;                        // the pack's potential intensity -> the model's Vp
const VENT = 2.2, RH_REF = 0.6;              // χ at 60% humidity; scales with the saturation deficit
const SHEAR_FLOOR = 1.2;                     // m/s; no storm sits in perfectly still air
const START_KT = 35, START_TREND = 0.25;     // a just-named storm, strengthening slowly (kt, kt/h)
const LAND = 0.085, V_LAND = 13.35 / MS_KT;
// Rougher ground slows the surface wind by about a tenth, on top of the decay.
const friction = (lf) => { const t = Math.max(0, Math.min(1, (lf - 0.3) / 0.4)); return 1 - 0.1 * t * t * (3 - 2 * t); };
const V_DEAD = 15, ACE_MIN = 34;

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
function motion(env, day, lat, lon) {
  const s = steerAt(env, day, lat, lon); if (!s) return null;
  const a = airAt(env, day, lat, lon); return [s[0] + UPPER * a.su + DRIFT_U, s[1] + UPPER * a.sv + DRIFT_V];
}
const degPerHour = (m, lat) => [(m[1] * 3600) / DEG_M, (m[0] * 3600) / (DEG_M * Math.max(0.1, Math.cos(lat * RAD)))];
/* Current motion as { kt, dir } with dir in compass degrees (toward). */
export function headingAt(env, day, lat, lon) {
  const m = motion(env, day, lat, lon); return m && { kt: Math.hypot(m[0], m[1]) * MS_KT, dir: (Math.atan2(m[0], m[1]) / RAD + 360) % 360 };
}

// ---- intensity ---------------------------------------------------------------
/* Conditions the equations see. All plain numbers:
 *   mpi kt · shear kt · rh % · hm m · gm K/100 m · ut m/s (forward speed) · lf 0..1 */
const vent = (e) => VENT * Math.max(0.02, 1 - e.rh / 100) / (1 - RH_REF) * Math.hypot(e.shear / MS_KT, SHEAR_FLOOR);
/* Ventilation index: how hard outside air works against a storm here, relative to
 * the ocean's push (Tang and Emanuel 2012). Below about 0.1 is friendly. */
export const ventilation = (e) => vent(e) / Math.max(5, (e.mpi / MS_KT) * PI_SCALE);
/* How much of the ocean's heat survives the storm's own stirring (0.13..1). */
function oceanFactor(v, vp, e) { return e.noWake ? 1 : 1 - 0.87 * Math.exp(-0.01 * Math.pow(Math.max(0.5, e.gm), -0.4) * e.hm * e.ut * vp / Math.max(v, 3)); }
export const wake = (kt, e) => oceanFactor(kt / MS_KT, (e.mpi / MS_KT) * PI_SCALE, e);

function tendency(v, m, e, chiS) {
  const vp = (e.mpi / MS_KT) * PI_SCALE, a = oceanFactor(v, vp, e), m3 = m * m * m, w = 1 - e.lf;
  const sea = RATE * (a * HEAT * vp * vp * m3 - (1 - (EPS + a * KAP) * m3) * v * v);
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
function pacCoast(lat) {
  if (lat <= PAC[0][0]) return PAC[0][1];
  for (let k = 1; k < PAC.length; k++) if (lat <= PAC[k][0]) { const f = (lat - PAC[k - 1][0]) / (PAC[k][0] - PAC[k - 1][0]); return PAC[k - 1][1] + f * (PAC[k][1] - PAC[k - 1][1]); }
  return PAC[PAC.length - 1][1];
}

/* env: a month from loadMonth plus { start } (day index of hour 0) and
 * { atlantic } (stop at the Pacific coast). Returns an hourly track.
 *
 * what: replay with one thing changed, { calm, moist, noWake }. A storm's path does
 * not depend on its strength here, so the replay follows the same road. */
export function integrate(env, seed, days = RACE_DAYS, what = null) {
  let { lat, lon } = seed, s = { v: START_KT, m: 0 }, ace = 0, peakV = 0, peakHr = 0, end = 'horizon', drift = null, here = null;
  const track = [];
  const look = (hr) => {
    const day = env.start + hr / 24, a = airAt(env, day, lat, lon), o = oceanAt(env, lat, lon), mpi = bilinear(env.mpi.values, env.mpi.grid, lat, lon);
    const e = { hr, lat, lon, shear: Math.hypot(a.su, a.sv) * MS_KT, dir: Math.atan2(a.sv, a.su), rh: a.rh, mpi: mpi === mpi ? mpi : 0, hm: o.hm, gm: o.gm, ut: 5, lf: landFraction(env, lat, lon) };
    if (what) { if (what.calm) e.shear = Math.min(e.shear, 5); if (what.moist) e.rh = Math.max(e.rh, 80); if (what.noWake) e.noWake = true; }
    return e;
  };
  for (let hr = 0; hr <= days * 24; hr++) {
    if (env.atlantic && lat >= 6 && lat <= 28 && lon < pacCoast(lat)) { end = 'left-basin'; break; }
    if (hr % TRACK_DT === 0) {
      const day = env.start + hr / 24, a = motion(env, day, lat, lon), p = a && degPerHour(a, lat), h = TRACK_DT / 2, b = p && motion(env, day + h / 24, lat + p[0] * h, lon + p[1] * h);
      if (b) { drift = degPerHour(b, lat + p[0] * h); drift.ms = Math.hypot(b[0], b[1]); } else drift = null;
    }
    const e = here || look(hr); if (drift) e.ut = Math.max(0.5, drift.ms);
    if (hr === 0) { s.m = startMoisture(s.v, e); }
    e.v = s.v * friction(e.lf); e.m = s.m; e.land = e.lf >= 0.5; track.push(e);
    if (hr % 6 === 0 && e.v >= ACE_MIN) ace += e.v * e.v;
    if (e.v > peakV) { peakV = e.v; peakHr = hr; }
    if (!drift || lat + drift[0] > 58 || lat + drift[0] < 0) { end = 'left-map'; break; }
    lat += drift[0]; lon += drift[1]; here = look(hr + 1); here.ut = e.ut;
    s = step(s, e, here);
    if (s.v < V_DEAD) { end = 'dissipated'; break; }
  }
  return { seed, track, ace: ace / 1e4, peakV, peakHr, end };
}

/* The same storm on the same path with one thing changed at a time: what was
 * holding it back? Peaks in kt. */
export function whatIf(env, s) {
  const run = (w) => integrate(env, s.seed, RACE_DAYS, w).peakV;
  return { calm: run({ calm: 1 }), moist: run({ moist: 1 }), noWake: run({ noWake: 1 }) };
}

/* Best-track winds are reported to the nearest 5 kt; so are ours. */
export const kt5 = (v) => Math.round(v / 5) * 5;
export const CAT_MIN = [0, 34, 64, 83, 96, 113, 137];
export function catIndex(v) { v = kt5(v); let c = 0; for (let k = 1; k < CAT_MIN.length; k++) if (v >= CAT_MIN[k]) c = k; return c; }   // 0 TD, 1 TS, 2..6 = Cat 1..5
export const CAT_SHORT = ['TD', 'TS', '1', '2', '3', '4', '5'];
export const CAT_NAME = ['Tropical depression', 'Tropical storm', 'Category 1', 'Category 2', 'Category 3', 'Category 4', 'Category 5'];
