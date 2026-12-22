/* model.js — the storm model: track + intensity, in closed-form steps.
 *
 * Track      Beta-and-advection. The storm rides a deep-layer steering wind
 *            (0.75·V850 + 0.25·V200, precomputed in the pack) plus ~2 m/s of
 *            beta drift toward the WNW. RK4, hourly.
 * Intensity  LGEM, the Logistic Growth Equation Model (DeMaria 2009, MWR 137):
 *              over water  dV/dt = κ·V − β·V·(V/Vmpi)^n
 *              over land   dV/dt = −α·(V − Vb)          (Kaplan–DeMaria)
 *            with a shear-only κ, since the pack carries no instability field.
 *
 * Deterministic on purpose: the same seed always grows the same storm, so a
 * daily puzzle is fair and a shared link replays exactly.
 */
import { bilinear, sampleTime } from './era5.js';

export const MS_KT = 1.94384;
export const RACE_DAYS = 15;                 // one race = 15 days, so one month tile is enough
const RAD = Math.PI / 180, DEG_M = 111195, DT_S = 3600;

const V0 = 35;                               // kt — a just-named tropical storm
const BETA_MS = 2.0, BETA_U = BETA_MS * Math.sin(320 * RAD), BETA_V = BETA_MS * Math.cos(320 * RAD);
// The two-level steering proxy is too purely zonal in the deep tropics; a small
// poleward nudge, gone by 25°, stands in for the ridge's western flank.
const POLE_MS = 1.6, POLE_FADE = 25;
const BETA = 1 / 24, N_EXP = 2.5;            // LGEM mortality (h⁻¹) and exponent
const KMAX = 1.0, SHEAR_ZERO = 15;           // κ = 1/day at zero shear, 0 at 15 m/s (29 kt)
const KAPPA_MIN = -1.0;
const ALPHA = 0.10, V_B = 14, R_LAND = 0.9;  // inland decay
const MPI_MIN = 30, V_DEAD = 15, ACE_MIN = 34;
const CORE_R = 0.9;                          // deg; land is felt over the inner core, not at a point

const CORE = (() => {
  const p = [[0, 0, 1]];
  for (const [f, w] of [[0.5, 0.6], [1, 1]]) for (let k = 0; k < 8; k++) { const a = (k / 8) * 2 * Math.PI; p.push([f * CORE_R * Math.cos(a), f * CORE_R * Math.sin(a), w]); }
  return p;
})();
export function landFraction(env, lat, lon) {
  const c = Math.max(0.2, Math.cos(lat * RAD)); let s = 0, w = 0;
  for (const [dx, dy, k] of CORE) { const v = bilinear(env.land.values, env.land.grid, lat + dy, lon + dx / c); if (v === v) { s += k * v; w += k; } }
  return w ? s / w : 0;
}

export function steering(env, day, lat, lon) {
  const u = sampleTime(env.steeru, day, lat, lon), v = sampleTime(env.steerv, day, lat, lon);
  return u === u && v === v ? [u, v] : null;
}
function motion(env, day, lat, lon) {
  const s = steering(env, day, lat, lon); if (!s) return null;
  const v = s[1] + BETA_V + POLE_MS * Math.max(0, (POLE_FADE - Math.abs(lat)) / POLE_FADE);
  return [(v * DT_S) / DEG_M, ((s[0] + BETA_U) * DT_S) / (DEG_M * Math.max(0.05, Math.cos(lat * RAD)))];
}
function step(env, day, lat, lon) {
  const h = 1 / 24;
  const a = motion(env, day, lat, lon); if (!a) return null;
  const b = motion(env, day + h / 2, lat + a[0] / 2, lon + a[1] / 2); if (!b) return null;
  const c = motion(env, day + h / 2, lat + b[0] / 2, lon + b[1] / 2); if (!c) return null;
  const d = motion(env, day + h, lat + c[0], lon + c[1]); if (!d) return null;
  return [lat + (a[0] + 2 * b[0] + 2 * c[0] + d[0]) / 6, lon + (a[1] + 2 * b[1] + 2 * c[1] + d[1]) / 6];
}
/* Current motion as { kt, dir } with dir in compass degrees (toward). */
export function headingAt(env, day, lat, lon) {
  const m = motion(env, day, lat, lon); if (!m) return null;
  const y = m[0], x = m[1] * Math.cos(lat * RAD);
  return { kt: (Math.hypot(x, y) * DEG_M) / DT_S * MS_KT, dir: ((Math.atan2(x, y) / RAD) + 360) % 360 };
}

export const growthRate = (shearMs) => Math.max(KAPPA_MIN, KMAX - (KMAX / SHEAR_ZERO) * shearMs) / 24;
/* One hour of intensity change, given what the storm is sitting in. */
export function intensityTendency(v, shearMs, mpiKt, landFrac) {
  const land = -ALPHA * (v - V_B);
  const water = mpiKt < MPI_MIN ? land : growthRate(shearMs) * v - BETA * v * Math.pow(v / mpiKt, N_EXP);
  return Math.max(-30, Math.min(30, (1 - landFrac) * water + landFrac * land));
}
/* Where intensity settles if nothing changes: V = MPI·(κ/β)^(1/n). */
export function steadyState(shearMs, mpiKt) { const k = growthRate(shearMs); return k <= 0 ? 0 : mpiKt * Math.pow(k / BETA, 1 / N_EXP); }

/* Pacific coast of the Americas, lon as a function of lat. West of it an
 * Atlantic storm has changed basins and stops counting. */
const PAC = [[7, -81], [10, -84], [12, -87], [14, -89], [16, -92], [18, -95], [20, -100], [22, -105], [25, -110]];
function pacCoast(lat) {
  if (lat <= PAC[0][0]) return PAC[0][1];
  for (let k = 1; k < PAC.length; k++) if (lat <= PAC[k][0]) { const f = (lat - PAC[k - 1][0]) / (PAC[k][0] - PAC[k - 1][0]); return PAC[k - 1][1] + f * (PAC[k][1] - PAC[k - 1][1]); }
  return PAC[PAC.length - 1][1];
}

/* env: a month from loadMonth plus { start } (day index of hour 0) and
 * { atlantic } (stop at the Pacific coast). Returns an hourly track. */
export function integrate(env, seed, days = RACE_DAYS) {
  let { lat, lon } = seed, v = V0, ace = 0, peakV = v, peakHr = 0, over = false, end = 'horizon';
  const track = [];
  for (let hr = 0; hr <= days * 24; hr++) {
    const day = env.start + hr / 24;
    if (env.atlantic && lat >= 6 && lat <= 28 && lon < pacCoast(lat)) { end = 'left-basin'; break; }
    let sh = sampleTime(env.shear, day, lat, lon); if (sh !== sh) sh = 0;
    let mpi = bilinear(env.mpi.values, env.mpi.grid, lat, lon); if (mpi !== mpi) mpi = 0;
    const lf = landFraction(env, lat, lon), land = lf >= 0.5;
    track.push({ hr, lat, lon, v, shear: sh * MS_KT, mpi, lf, land });
    if (hr % 6 === 0 && v >= ACE_MIN) ace += v * v;
    if (v > peakV) { peakV = v; peakHr = hr; }

    let nv = v + intensityTendency(v, sh, mpi, lf);
    if (land && !over) nv *= R_LAND; else if (!land && over) nv /= R_LAND;
    over = land; v = Math.max(8, nv);
    if (v < V_DEAD) { end = 'dissipated'; break; }
    const p = step(env, day, lat, lon);
    if (!p || p[0] > 58 || p[0] < 0) { end = 'left-map'; break; }
    lat = p[0]; lon = p[1];
  }
  return { seed, track, ace: ace / 1e4, peakV, peakHr, end };
}

/* Best-track winds are reported to the nearest 5 kt; so are ours. */
export const kt5 = (v) => Math.round(v / 5) * 5;
export const CAT_MIN = [0, 34, 64, 83, 96, 113, 137];
export function catIndex(v) { v = kt5(v); let c = 0; for (let k = 1; k < CAT_MIN.length; k++) if (v >= CAT_MIN[k]) c = k; return c; }   // 0 TD, 1 TS, 2..6 = Cat 1..5
export const CAT_SHORT = ['TD', 'TS', '1', '2', '3', '4', '5'];
export const CAT_NAME = ['Tropical depression', 'Tropical storm', 'Category 1', 'Category 2', 'Category 3', 'Category 4', 'Category 5'];
