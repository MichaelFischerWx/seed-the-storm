/* story.js — reads a finished track and says, in plain words, what happened.
 *
 * Every claim is checked against the numbers it is built from: superlatives
 * ("the lowest of the four") are only used when they are true.
 */
import { kt5, catIndex, CAT_NAME, steadyState, MS_KT } from './model.js';

const avg = (a, f) => (a.length ? a.reduce((s, p) => s + f(p), 0) / a.length : 0);
const day = (hr) => `day ${Math.max(1, Math.ceil(hr / 24))}`;
export const strength = (v, term = 'hurricane') => {
  const c = catIndex(v); return c >= 2 ? `Category ${c - 1} ${term}` : c === 1 ? 'tropical storm' : 'tropical depression';
};
export const catLabel = (v) => CAT_NAME[catIndex(v)];

export function facts(s) {
  const T = s.track, pk = s.peakHr, up = T.slice(0, Math.max(6, pk + 1)), after = T.slice(pk, pk + 37), water = up.filter((p) => p.lf < 0.3);
  let ri = 0, riHr = -1; for (let h = 24; h < T.length; h++) { const d = T[h].v - T[h - 24].v; if (d > ri) { ri = d; riHr = h; } }
  const land = T.findIndex((p) => p.lf >= 0.5), cool = T.findIndex((p, i) => i > 6 && p.mpi < 65 && p.lf < 0.2);
  let sh = -1, run = 0; for (let h = 0; h < T.length; h++) { run = T[h].shear >= 25 && T[h].lf < 0.4 ? run + 1 : 0; if (run === 12) { sh = h - 11; break; } }
  let turn = -1, minLon = 999; for (const p of T) { if (p.lon < minLon) minLon = p.lon; if (turn < 0 && p.lat > 22 && p.lon > minLon + 2) turn = p.hr; }
  const f = {
    peak: kt5(s.peakV), cat: catIndex(s.peakV), pk, upShear: avg(water.length ? water : up, (p) => p.shear), upMpi: avg(water.length ? water : up, (p) => p.mpi),
    ri: Math.round(ri), riHr, landHr: land, landV: land > 0 ? T[land - 1].v : land === 0 ? T[0].v : 0, coolHr: cool, shearHr: sh, turnHr: turn, days: (T.length - 1) / 24,
    ceiling: Math.max(...up.map((p) => (p.mpi > 0 ? p.v / p.mpi : 0))),
  };
  // What stopped it. Compare the day before the peak with the day and a half
  // after, and ask which change lowered the storm's ceiling more.
  const before = T.slice(Math.max(0, pk - 24), pk + 1), wet = after.filter((p) => p.lf < 0.5), al = avg(after, (p) => p.lf), as = avg(after, (p) => p.shear), am = avg(wet, (p) => p.mpi);
  const s0 = avg(before, (p) => p.shear), m0 = avg(before, (p) => p.mpi), roof = (kt, m) => steadyState(kt / MS_KT, m), dS = roof(s0, m0) - roof(as, m0), dM = roof(s0, m0) - roof(s0, am);
  f.after = { shear: as, mpi: am, maxShear: Math.max(...after.map((p) => p.shear)), minMpi: Math.min(...wet.map((p) => p.mpi)), rise: as - s0 };
  const left = T.length - 1 - pk;
  f.stop = s.end === 'left-basin' && left < 30 ? 'basin' : s.end === 'left-map' && left < 30 ? 'north' : al > 0.22 ? 'land' : s.end === 'horizon' && left < 8 ? 'time'
    : pk < 12 ? (as > 17 ? 'shear' : am < 85 ? 'cool' : 'ceiling') : Math.max(dS, dM) < 5 ? 'ceiling' : dS >= dM ? 'shear' : 'cool';
  return f;
}

/* Why a storm topped out where it did. `mid` is the name inside a sentence, for
 * storms called "It" or "This storm". */
export function fate(s, f = facts(s)) {
  const n = s.name, mid = s.mid || n, d = day(f.pk);
  switch (f.stop) {
    case 'land': return f.pk < 12 ? `${n} formed too close to land and never had the open water it needed.` : `${n} was cut off from the ocean when it ran into land after ${d}.`;
    case 'shear': return f.pk < 12 ? `${n} spent its first days in ${Math.round(f.after.shear)} kt of wind shear and never got organized.` : f.after.maxShear < 26 ? `After ${d}, wind shear rose to ${Math.round(f.after.maxShear)} kt, enough to stop ${mid} from growing any further.` : `After ${d}, wind shear climbed to ${Math.round(f.after.maxShear)} kt and tilted ${mid} apart.`;
    case 'cool': return f.pk < 12 ? `${n} formed over water too cool to feed it.` : f.after.minMpi < 70 ? `${n} moved over cool water after ${d}, where the ocean could no longer feed it.` : `After ${d}, ${mid} moved over less favorable water that could support only about ${Math.round(f.after.mpi / 5) * 5} kt.`;
    case 'basin': return `${n} crossed Central America and left the Atlantic on ${day(s.track.length)}.`;
    case 'north': return `${n} raced north into the mid-latitudes and left the tropics behind.`;
    case 'time': return `${n} was still going strong when the 15-day forecast window closed.`;
    default: return `${n} leveled off on ${d} near the limit its ocean and shear allowed.`;
  }
}

/* Why the winner won, against the rest of the field. */
export function whyWinner(w, all) {
  const f = facts(w), rest = all.filter((s) => s !== w).map((s) => facts(s));
  const calmest = rest.every((r) => r.upShear > f.upShear + 0.7), hottest = rest.every((r) => r.upMpi < f.upMpi - 1.5);
  const sh = Math.round(f.upShear), mp = Math.round(f.upMpi / 5) * 5, longest = rest.every((r) => r.pk < f.pk - 5);
  let s = `On the way to its peak, ${w.name} averaged ${sh} kt of shear${calmest ? ', the least of the four' : ''}, over water that could support ${mp} kt${hottest ? ', the most fuel on the map' : ''}.`;
  if (calmest && hottest) s = `${w.name} had the calmest air (${sh} kt of shear on the way up) and the most fuel (water that could support ${mp} kt) of the four.`;
  else if (!calmest && !hottest) s += longest ? ` Neither was the best on the map, but it had the longest run before anything stopped it: ${(f.pk / 24).toFixed(1)} days.` : ' Neither was the best on the map, but it was the best combination.';
  return s;
}

/* Things worth interrupting the race for, in time order. */
export function events(s, term) {
  const T = s.track, f = facts(s), out = [], n = s.name, Term = term[0].toUpperCase() + term.slice(1);
  let c = catIndex(T[0].v);
  for (const p of T) { const k = catIndex(p.v); if (k > c) { c = k; if (k === 2) out.push({ hr: p.hr, k: 'hurricane', t: `${n} becomes a ${term}` }); else if (k === 4) out.push({ hr: p.hr, k: 'major', t: `${n} hits Category 3` }); else if (k === 6) out.push({ hr: p.hr, k: 'cat5', big: 1, t: `${n} reaches Category 5` }); } }
  if (f.ri >= 30) { let h = 24; while (h < f.riHr && Math.round(T[h].v - T[h - 24].v) < 30) h++; out.push({ hr: h, k: 'ri', big: f.ri >= 40 ? 1 : 0, t: `${n}: rapid intensification`, d: `Up ${Math.round(T[h].v - T[h - 24].v)} kt in 24 hours` }); }
  if (f.landHr > 0 && f.landV >= 34) out.push({ hr: f.landHr, k: 'land', big: f.landV >= 64 ? 1 : 0, t: `${n} makes landfall`, d: `At ${kt5(f.landV)} kt. No ocean, no fuel` });
  if (f.shearHr > 0 && T[f.shearHr].v >= 40) out.push({ hr: f.shearHr + 4, k: 'shear', t: `${n} hits strong shear`, d: `${Math.round(T[Math.min(T.length - 1, f.shearHr + 4)].shear)} kt is tilting the storm` });
  if (f.coolHr > 0 && T[f.coolHr].v >= 40) out.push({ hr: f.coolHr, k: 'cool', t: `${n} reaches cool water` });
  if (s.end === 'dissipated') out.push({ hr: T.length - 1, k: 'end', t: `${n} dissipates` });
  if (s.end === 'left-basin') out.push({ hr: T.length - 1, k: 'end', t: `${n} crosses into the Pacific` });
  return out.map((e) => ({ ...e, s }));
}
