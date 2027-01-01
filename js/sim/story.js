/* story.js — reads a finished track and says, in plain words, what happened.
 *
 * Every claim is checked against the numbers it is built from: superlatives
 * ("the lowest of the four") are only used when they are true.
 */
import { kt5, catIndex, CAT_NAME, steadyState, wake, MS_KT } from './model.js';

const avg = (a, f) => (a.length ? a.reduce((s, p) => s + f(p), 0) / a.length : 0);
const day = (hr) => `day ${Math.max(1, Math.ceil(hr / 24))}`;
export const strength = (v, term = 'hurricane') => {
  const c = catIndex(v); return c >= 2 ? `Category ${c - 1} ${term}` : c === 1 ? 'tropical storm' : 'tropical depression';
};
export const catLabel = (v) => CAT_NAME[catIndex(v)];

/* First hour of the first unbroken 12 h in which `test` holds, or -1. */
function spell(T, test) { let run = 0; for (let h = 0; h < T.length; h++) { run = test(T[h]) ? run + 1 : 0; if (run === 12) return h - 11; } return -1; }
const KEYS = ['shear', 'rh', 'mpi', 'hm', 'gm', 'ut', 'chill'];
const typical = (a) => { const e = { lf: 0 }; for (const k of KEYS) e[k] = avg(a, (p) => p[k] || 0); return e; };
/* Another storm of the round, by its place in it. */
const other = (s, id) => (s.kin && s.kin[id]) || 'another storm';
const FAIR = { shear: 10, rh: 62, mpi: 140, hm: 40, gm: 6, ut: 5, chill: 0, lf: 0 };

export function facts(s) {
  const T = s.track, pk = s.peakHr, up = T.slice(0, Math.max(6, pk + 1)), after = T.slice(pk, pk + 37), water = up.filter((p) => p.lf < 0.3);
  let ri = 0, riHr = -1; for (let h = 24; h < T.length; h++) { const d = T[h].v - T[h - 24].v; if (d > ri) { ri = d; riHr = h; } }
  const land = T.findIndex((p) => p.lf >= 0.5), cool = T.findIndex((p, i) => i > 6 && p.mpi < 65 && p.lf < 0.2);
  let turn = -1, minLon = 999; for (const p of T) { if (p.lon < minLon) minLon = p.lon; if (turn < 0 && p.lat > 22 && p.lon > minLon + 2) turn = p.hr; }
  const mean = typical(water.length ? water : up);
  const f = {
    peak: kt5(s.peakV), cat: catIndex(s.peakV), pk, upShear: mean.shear, upRh: mean.rh, upMpi: mean.mpi,
    ri: Math.round(ri), riHr, landHr: land, landV: land > 0 ? T[land - 1].v : land === 0 ? T[0].v : 0, coolHr: cool, turnHr: turn, days: (T.length - 1) / 24,
    shearHr: spell(T, (p) => p.shear >= 25 && p.lf < 0.4), dryHr: spell(T, (p) => p.rh < 38 && p.lf < 0.4), wakeHr: spell(T, (p) => p.v >= 64 && p.lf < 0.1 && p.mpi > 90 && wake(p.v, p) < 0.62),
    tornHr: spell(T, (p) => p.torn >= 6 && p.v >= 38 && p.lf < 0.3), pairHr: spell(T, (p) => p.push >= 1.2 && p.v >= 30), trailHr: spell(T, (p) => p.chill >= 0.35 && p.v >= 40 && p.lf < 0.1), ercHr: T.findIndex((p) => p.erc >= 0),
    ceiling: Math.max(...up.map((p) => (p.mpi > 0 ? p.v / p.mpi : 0))), topMpi: Math.max(...(water.length ? water : up).map((p) => p.mpi)),
    grewIn: Math.max(...T.slice(0, Math.max(1, pk - 5)).filter((p, h) => T[Math.min(pk, h + 6)].v > p.v + 1).map((p) => p.shear), 0), again: -1, againV: 0,
  };
  // What made it: the two days in which it gained the most, and the day and a half before them.
  const span = Math.min(48, pk); let from = 0, gain = 0; for (let h = 0; h + span <= pk; h++) if (T[h + span].v - T[h].v > gain) { gain = T[h + span].v - T[h].v; from = h; }
  const run = T.slice(from, from + span + 1), lead = T.slice(Math.max(0, from - 36), from); f.runHr = from; f.runShear = avg(run, (p) => p.shear); f.leadShear = lead.length < 12 ? f.runShear : avg(lead, (p) => p.shear);
  f.eased = gain >= 20 && f.leadShear >= 22 && f.leadShear - f.runShear >= 9;
  // What stopped it. Average the conditions before the peak and after it, then
  // swap them in one at a time and ask which one lowered the ceiling the most.
  const wet = after.filter((p) => p.lf < 0.5), late = typical(wet.length ? wet : after), al = avg(after, (p) => p.lf), early = pk < 12, was = early ? FAIR : typical(T.slice(Math.max(0, pk - 36), Math.max(1, pk - 5)));
  const roof = steadyState(was), drop = (...k) => { const e = { ...was }; for (const q of k) e[q] = late[q]; return roof - steadyState(e); };
  const cause = [['shear', drop('shear')], ['dry', drop('rh')], ['cool', late.mpi < was.mpi - 10 ? drop('mpi') : 0], ['wake', s.peakV >= 64 && wake(s.peakV, late) < 0.75 ? drop('hm', 'gm', 'ut') : 0]].sort((x, y) => y[1] - x[1])[0];
  f.after = { ...late, maxShear: Math.max(...after.map((p) => p.shear)), minRh: Math.min(...after.map((p) => p.rh)), minMpi: Math.min(...(wet.length ? wet : after).map((p) => p.mpi)), slower: late.ut < was.ut * 0.8 };
  // A second peak: it lost at least 15 kt, then won back at least half of that and came near its best.
  let low = pk; for (let h = pk; h < T.length; h++) if (T[h].v < T[low].v) { if (f.again < 0 || T[h].v > T[f.again].v - 15) low = h; } else if (s.peakV - T[low].v >= 15 && T[h].v - T[low].v >= Math.max(10, 0.5 * (s.peakV - T[low].v)) && T[h].v > s.peakV - 25 && T[h].v > f.againV) { f.again = h; f.againV = T[h].v; }
  f.before = was; f.cap = kt5(steadyState({ ...was, shear: late.shear })); const left = T.length - 1 - pk;
  const trail = cause[0] === 'cool' && late.chill - was.chill > 0.25 && 0.146 * (late.chill - was.chill) * was.mpi > 0.5 * (was.mpi - late.mpi), swap = f.ercHr >= 0 && f.ercHr >= pk - 14 && f.ercHr <= pk + 2;
  f.trailBy = trail ? (after.find((p) => p.chill > 0.25) || {}).chillBy : -1;
  f.stop = s.end === 'merged' && left < 30 ? 'merged' : s.end === 'left-basin' && left < 30 ? 'basin' : s.end === 'left-map' && left < 30 ? 'north' : al > 0.22 ? 'land' : s.end === 'horizon' && left < 8 ? 'time' : swap ? 'eyewall' : cause[1] < 5 ? 'ceiling' : trail ? 'trail' : cause[0];
  // Shear that came from another storm, when it was a fair part of what stopped this one.
  const calmer = wet.length ? wet : after, lent = avg(calmer, (p) => p.torn || 0), worst = calmer.reduce((m, p) => ((p.torn || 0) > (m.torn || 0) ? p : m), {});
  f.lent = lent >= 4 && lent >= 0.22 * late.shear ? { kt: Math.round(worst.torn), by: worst.tornBy } : null;
  f.also = f.stop === 'eyewall' && cause[1] >= 12 ? cause[0] : '';
  return f;
}

/* Why a storm topped out where it did. `mid` is the name inside a sentence, for
 * storms called "Your storm" or "This storm". */
export function fate(s, f = facts(s)) {
  const back = f.again > 0 && !['land', 'merged', 'basin', 'north'].includes(f.stop) ? f.stop === 'eyewall' && kt5(f.againV) < f.peak ? ` The closest it came was ${kt5(f.againV)} kt on ${day(f.again)}.` : ` It rallied to ${kt5(f.againV)} kt on ${day(f.again)}, ${kt5(f.againV) >= f.peak ? 'level with its first peak' : f.peak - kt5(f.againV) <= 10 ? 'just short of its first peak' : `still ${f.peak - kt5(f.againV)} kt below its first peak`}.` : '';
  return stopped(s, f) + back;
}
function stopped(s, f) {
  const n = s.name, mid = s.mid || n, d = day(f.pk), A = f.after, early = f.pk < 12, parched = A.rh < 50 && (early || A.maxShear >= 20 || (f.cap >= 40 && f.cap <= f.peak - 5)) ? ` ${early ? 'The air around it was dry too' : 'By then the air around it was dry'}, near ${Math.round(A.rh)}% humidity, which made it worse.` : '';
  switch (f.stop) {
    case 'land': return early ? `${n} formed too close to land and never had the open water it needed.` : `${n} was cut off from the ocean when it ran into land after ${d}.`;
    case 'shear': return (early ? `${n} spent its first days in ${Math.round(A.shear)} kt of wind shear and never got organized.` : A.maxShear < 20 && A.rh < 50 && !(f.cap >= 40 && f.cap <= f.peak - 5) ? `After ${d}, dry air closed in on ${mid}: humidity near ${Math.round(A.rh)}%, with enough shear (${Math.round(A.maxShear)} kt) to carry it into the core.` : A.maxShear < 26 ? `After ${d}, wind shear ${A.maxShear <= f.grewIn + 1 ? 'was back up' : 'rose'} to ${Math.round(A.maxShear)} kt.${f.cap >= 40 && f.cap <= f.peak - 5 ? ` With that much, about ${f.cap} kt was the most ${mid} could hold.` : ` That was enough to stop ${mid} from growing any further.`}` : `After ${d}, wind shear climbed to ${Math.round(A.maxShear)} kt and tilted ${mid} apart.`) + (f.lent ? ` ${other(s, f.lent.by)}’s winds supplied up to ${f.lent.kt} kt of the shear.`.replace(/^ a/, ' A') : '') + parched;
    case 'dry': return early ? `${n} started out in dry air, with humidity near ${Math.round(A.rh)}%, and its thunderstorms never took hold.` : A.minRh >= 55 ? `After ${d}, ${mid} left the moistest air behind. With humidity down to ${Math.round(A.minRh)}% and ${Math.round(A.maxShear)} kt of shear, it could not hold its strength.` : `After ${d}, ${mid} ran into dry air. Humidity fell to ${Math.round(A.minRh)}%, and shear carried that air into the core.`;
    case 'cool': return early ? `${n} formed over water too cool to feed it.` : A.minMpi < 70 ? `${n} moved over cool water after ${d}, where the ocean could no longer feed it.` : `After ${d}, ${mid} left water that could support ${kt5(f.before.mpi)} kt for water that could support only ${kt5(A.mpi)} kt.`;
    case 'wake': return early ? `${n} sat over a thin layer of warm water and soon stirred up the cold water below.` : A.slower && A.ut < 4.2 ? `After ${d}, ${mid} slowed to about ${Math.round(A.ut * MS_KT)} kt and stirred up cold water from below, cooling its own supply.` : `After ${d}, ${mid} crossed a thinner layer of warm water and stirred up the cold water beneath it.`;
    case 'merged': return `${n} drifted too close to ${other(s, s.into)} on ${day(s.track.length)} and was absorbed by it.`;
    case 'trail': return `After ${d}, ${mid} crossed the cold wake that ${other(s, f.trailBy)} had left behind, and the water there had less heat to give.`;
    case 'eyewall': return `${n} peaked on ${d}, just as a second eyewall formed and began to choke off the first. ${{ shear: `While it was rebuilding, wind shear rose to ${Math.round(A.maxShear)} kt`, dry: `While it was rebuilding, humidity around it fell to ${Math.round(A.minRh)}%`, cool: 'While it was rebuilding, it moved over cooler water', wake: 'While it was rebuilding, it stirred up cold water from below' }[f.also] || 'It never got all the way back'}${f.also ? ', so it never got all the way back' : ''}.`;
    case 'basin': return `${n} crossed Central America and left the Atlantic on ${day(s.track.length)}.`;
    case 'north': return `${n} raced north into the mid-latitudes and left the tropics behind.`;
    case 'time': return `${n} was still going strong when the 15-day forecast window closed.`;
    default: return `${n} leveled off on ${d}, near the limit its surroundings allowed.`;
  }
}

/* What the winner had more of than anyone else, as phrases. Shear above HOSTILE is
 * never praised, even when the others had it worse. */
const HOSTILE = 25, least = (f, rest) => rest.every((r) => r.upShear > f.upShear + 0.7);
function assets(f, rest, nums) {
  const best = [], n = (x) => (nums ? ` (${x})` : '');
  if (f.upShear < HOSTILE && least(f, rest)) best.push(`the least shear${n(`${Math.round(f.upShear)} kt`)}`);
  if (rest.every((r) => r.upRh < f.upRh - 1)) best.push(`${f.upRh < 55 ? 'the least dry' : 'the moistest'} air${n(`${Math.round(f.upRh)}%`)}`);
  if (rest.every((r) => r.upMpi < f.upMpi - 1.5)) best.push(`the highest ocean limit${n(`${kt5(f.topMpi)} kt`)}`);
  return best;
}
const list = (a) => (a.length > 2 ? `${a[0]}, ${a[1]} and ${a[2]}` : a.join(' and '));
const eased = (f) => `shear eased from ${Math.round(f.leadShear)} to ${Math.round(f.runShear)} kt on ${day(f.runHr + 1)}`;

/* Why it won in one line, for the top of the results. */
export function whyShort(w, all) {
  const f = facts(w), rest = all.filter((s) => s !== w).map((s) => facts(s)), best = assets(f, rest, true);
  if (f.eased) return `Its break came when ${eased(f)}.`;
  if (f.upShear >= HOSTILE) return f.upRh >= 62 ? `Shear was hostile (${Math.round(f.upShear)} kt), but moist air (${Math.round(f.upRh)}%) kept its core going.` : least(f, rest) ? `Shear was hostile (${Math.round(f.upShear)} kt), but the others had it worse.` : best.length ? `It had ${list(best)}.` : `It pushed through ${Math.round(f.upShear)} kt of shear over water that could support ${kt5(f.topMpi)} kt.`;
  if (best.length) return `It had ${list(best)}.`;
  return rest.every((r) => r.pk < f.pk - 5) ? `It kept growing the longest: ${(f.pk / 24).toFixed(1)} days.` : `It had the best mix: ${Math.round(f.upShear)} kt of shear, ${Math.round(f.upRh)}% humidity and an ocean limit of ${kt5(f.topMpi)} kt.`;
}

/* Why the winner won, against the rest of the field. */
export function whyWinner(w, all) {
  const four = all.length === 4; const f = facts(w), rest = all.filter((s) => s !== w).map((s) => facts(s)), best = assets(f, rest, false), longest = rest.every((r) => r.pk < f.pk - 5);
  const water = kt5(w.peakV) > kt5(f.topMpi) ? `supports about ${kt5(f.topMpi)} kt in a normal year. It went past that, as about 1 in 75 real storms does` : `could support up to ${kt5(f.topMpi)} kt`;
  const why = best.length ? `It had ${list(best)} of the ${four ? 'four' : 'three'}.` : longest ? `None of those was the best ${four ? 'on the map' : 'of the three'}, but it had the longest run before anything stopped it: ${(f.pk / 24).toFixed(1)} days.` : f.eased || f.upShear >= HOSTILE ? '' : `None of those was the best ${four ? 'on the map' : 'of the three'}, but together they were the best combination.`;
  const turn = f.eased ? `The turning point: ${eased(f)}, and it gained ${Math.round(w.track[Math.min(f.pk, f.runHr + 48)].v - w.track[f.runHr].v)} kt in the next two days.` : f.upShear >= HOSTILE ? `That much shear stops most storms. ${f.upRh >= 62 ? 'Moist air kept its core from drying out.' : least(f, rest) ? 'The others had even more.' : ''}`.trim() : '';
  return [`On the way to its peak, ${w.mid || w.name} averaged ${Math.round(f.upShear)} kt of shear and ${Math.round(f.upRh)}% humidity, over water that ${water}.`, turn, why].filter(Boolean).join(' ');
}

/* Where a storm's ACE came from: how long it lasted at each strength. */
export function lived(s, term = 'hurricane') {
  const days = (v) => s.track.filter((p) => kt5(p.v) >= v).length / 24, d = (x) => (x < 0.95 ? `${Math.max(1, Math.round(x * 24))} hours` : `${x.toFixed(1).replace('.0', '')} day${x < 1.05 ? '' : 's'}`), a = days(35), b = days(65), c = days(100);
  return c >= 0.5 ? `${d(c)} at Category 3 or higher` : b >= 0.25 ? `${d(b)} as a ${term}` : a > 0 ? `${d(a)} as a tropical storm` : 'never a tropical storm';
}

/* Things worth interrupting the race for, in time order. */
export function events(s, term) {
  const T = s.track, f = facts(s), out = [], n = s.name, Term = term[0].toUpperCase() + term.slice(1);
  const tilt = (p) => (p.torn >= 5 && p.torn >= 0.25 * p.shear ? `${Math.round(p.shear)} kt, ${Math.round(p.torn)} of it from ${other(s, p.tornBy)}` : `${Math.round(p.shear)} kt is tilting the storm`);
  let c = catIndex(T[0].v);
  for (const p of T) { const k = catIndex(p.v); if (k > c) { c = k; if (k === 2) out.push({ hr: p.hr, k: 'hurricane', t: `${n} becomes a ${term}` }); else if (k === 4) out.push({ hr: p.hr, k: 'major', t: `${n} hits Category 3` }); else if (k === 6) out.push({ hr: p.hr, k: 'cat5', big: 1, t: `${n} reaches Category 5` }); } }
  if (f.ri >= 30) { let h = 24; while (h < f.riHr && Math.round(T[h].v - T[h - 24].v) < 30) h++; out.push({ hr: h, k: 'ri', big: f.ri >= 40 ? 1 : 0, t: `${n}: rapid intensification`, d: `Up ${Math.round(T[h].v - T[h - 24].v)} kt in 24 hours` }); }
  if (f.landHr > 0 && f.landV >= 34) out.push({ hr: f.landHr, k: 'land', big: f.landV >= 64 ? 1 : 0, t: `${n} makes landfall`, d: `At ${kt5(f.landV)} kt. No ocean, no fuel` });
  if (f.shearHr > 0 && T[f.shearHr].v >= 40) out.push({ hr: f.shearHr + 4, k: 'shear', t: `${n} hits strong shear`, d: tilt(T[Math.min(T.length - 1, f.shearHr + 4)]) });
  if (f.tornHr >= 0 && f.tornHr < T.length - 6 && !(f.shearHr > 0 && Math.abs(f.shearHr - f.tornHr) < 30)) { const p = T[Math.min(T.length - 1, f.tornHr + 6)]; if (p.torn) out.push({ hr: p.hr, k: 'torn', pair: `torn${[s.i, p.tornBy].sort().join()}`, t: `${other(s, p.tornBy)} is shearing ${n}`.replace(/^a/, 'A'), d: `Its winds add ${Math.round(p.torn)} kt of shear` }); }
  if (f.dryHr > 0 && T[f.dryHr].v >= 45) out.push({ hr: f.dryHr + 2, k: 'dry', t: `${n} pulls in dry air`, d: `Humidity ${Math.round(T[Math.min(T.length - 1, f.dryHr + 2)].rh)}%` });
  if (f.wakeHr > 0) out.push({ hr: f.wakeHr, k: 'wake', t: `${n} is churning up cold water`, d: `Moving at only ${Math.round(T[f.wakeHr].ut * MS_KT)} kt` });
  if (f.pairHr >= 0 && f.pairHr < T.length - 6) { const h = Math.max(6, f.pairHr), by = T[h].pushBy; out.push({ hr: h, k: 'pair', pair: [s.i, by].sort().join(), t: `${n} and ${other(s, by)} swing each other around`, d: 'Storms this close steer each other' }); }
  if (f.trailHr > 0) out.push({ hr: f.trailHr, k: 'trail', t: `${n} crosses the cold wake of ${other(s, T[f.trailHr].chillBy)}`, d: `The water is ${T[f.trailHr].chill.toFixed(1)} °C cooler there` });
  if (f.ercHr > 0) out.push({ hr: f.ercHr + 6 < T.length ? f.ercHr + 6 : f.ercHr, k: 'erc', t: `${n} grows a second eyewall`, d: 'The new ring chokes off the old one' });
  if (f.coolHr > 0 && T[f.coolHr].v >= 40) out.push({ hr: f.coolHr, k: 'cool', t: `${n} reaches cool water` });
  if (s.end === 'dissipated') out.push({ hr: T.length - 1, k: 'end', t: `${n} dissipates` });
  if (s.end === 'merged') out.push({ hr: T.length - 1, k: 'end', t: `${other(s, s.into)} absorbs ${n}`.replace(/^a/, 'A') });
  if (s.end === 'left-basin') out.push({ hr: T.length - 1, k: 'end', t: `${n} crosses into the Pacific` });
  return out.map((e) => ({ ...e, s }));
}
