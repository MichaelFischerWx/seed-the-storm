/* look.js — turns forecast numbers into the way a storm should look from space.
 *
 * The mapping follows how satellite analysts read storms (the Dvorak idea):
 * a loose cluster -> curved bands -> a dense overcast -> a ragged eye -> a clear
 * eye in a cold ring. Each step is a set of real satellite scenes ("plates").
 * Shear swaps in scenes whose thunderstorms have been pushed off the centre and
 * turns them to face downwind; land and cold water strip a storm to its low swirl.
 */
import { PLATES } from './plates.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

/* PLATES index lists by stage of life: l0..l4 clean storms from depression to
 * Category 5, s1/s2 sheared, dy dying swirl, et going extratropical. */
const SETS = {}; PLATES.forEach((p, i) => (SETS[p.c] = SETS[p.c] || []).push(i));
const LEVELS = [['l0', 27], ['l1', 49], ['l2', 78], ['l3', 106], ['l4', 134]];
const OFFSET = { l0: 0, l1: 3, l2: 1, l3: 5, l4: 2, s1: 1, s2: 2, dy: 1, et: 4 };

/* Which plate of a set this storm uses. Storms in one round are dealt
 * consecutive numbers, so no two of them wear the same picture. */
export const castOf = (s) => (s.cast == null ? Math.floor((s.seed || 0) * 997) : s.cast);
const plateOf = (set, cast) => SETS[set][(cast + OFFSET[set]) % SETS[set].length];

/* The (up to) four plates to blend for a storm in this state: [index, weight]. */
export function platesFor(s) {
  const v = s.v, w = {}, add = (k, x) => { if (x > 0) w[k] = (w[k] || 0) + x; };
  let i = 0; while (i < 3 && v > LEVELS[i + 1][1]) i++;
  const t = smooth(LEVELS[i][1], LEVELS[i + 1][1], v), dry = clamp((0.48 - (s.m == null ? 0.6 : s.m)) / 0.28, 0, 1);
  const felt = smooth(13, 29, (s.felt == null ? s.shear || 0 : s.felt) + dry * 7) * (1 - 0.7 * smooth(98, 132, v) * (1 - 0.85 * smooth(28, 42, s.felt == null ? s.shear || 0 : s.felt))), et = smooth(36, 45, Math.abs(s.lat || 0)) * 0.92;
  const dying = smooth(0.3, 0.7, s.decay || 0) * (1 - smooth(48, 78, v));
  for (const [k, x] of [[LEVELS[i][0], 1 - t], [LEVELS[i + 1][0], t]]) {
    const y = x * (1 - et) * (1 - dying);
    const f = y * felt, faint = k === 'l0' || k === 'l1' ? 0.85 * (1 - smooth(30, 50, v)) : 0;   // a depression in shear is a bare swirl with a few showers
    add(k, y * (1 - felt)); add(k === 'l0' || k === 'l1' ? 's1' : 's2', f * (1 - faint)); add('dy', f * faint);
  }
  add('et', et * (1 - dying)); add('dy', dying);
  // Keep the strongest four, fading the fourth out before a fifth could replace it.
  const L = Object.entries(w).sort((a, b) => b[1] - a[1]), cut = L[4] ? L[4][1] : 0, c = castOf(s);
  return L.slice(0, 4).map(([k, x]) => [plateOf(k, c), x - cut, k]);
}

/* The real storm whose clouds dominate the picture right now, e.g. "Hurricane Sam, 2021". */
export function cloudsOf(s, brief) {
  const [a, b] = platesFor(s).sort((x, y) => y[1] - x[1]).map(([i, x]) => ({ ...PLATES[i], x }));
  const kind = (p) => (p.kt < 34 ? 'Tropical Depression' : p.kt < 64 ? 'Tropical Storm' : 'Hurricane'), year = (p) => p.on.slice(0, 4);
  if (!b || b.x < a.x * 0.45 || b.name === a.name) return `${kind(a)} ${a.name}, ${year(a)}`;
  if (brief) return `${a.name} (${year(a)}) and ${b.name} (${year(b)})`;
  return kind(a) === kind(b) ? `${kind(a)}s ${a.name} (${year(a)}) and ${b.name} (${year(b)})` : `${kind(a)} ${a.name} (${year(a)}) and ${kind(b)} ${b.name} (${year(b)})`;
}

/* s: { v kt, shear kt, dir (radians, the way the shear points, math convention),
 *      lean (the same, smoothed over a day), m 0..1 core moisture, decay 0..1, lat,
 *      seed, cast, size, ring 0..1 progress of an eyewall replacement (-1 if none), eye width x }  */
export function stormLook(s) {
  const v = s.v, V = clamp(v / 160, 0, 1.1), decay = s.decay || 0, shear = s.felt == null ? s.shear || 0 : s.felt;
  const felt = clamp((shear - 9) / 30, 0, 1) * (1 - 0.45 * smooth(70, 140, v) * (1 - smooth(28, 42, shear)));
  const q = s.ring >= 0 ? s.ring : -1, turn = smooth(0.7, 1, q), eye = (s.eye || 1) * (1 + 0.65 * turn);
  const clear = smooth(74, 112, v) * (1 - 0.8 * felt) * (1 - decay) * (1 - 0.45 * smooth(0.25, 0.5, q) * (1 - turn));
  const lean = s.lean == null ? s.dir || 0 : s.lean, size = s.size || 1;
  const P = platesFor(s).map(([i, w, k]) => { const p = PLATES[i]; return { i, w, turn: k === 'et' ? 0 : lean - p.dir, scale: clamp(Math.sqrt(p.rc / 2.5), 0.78, 1.28), eye: p.eye }; });
  return {
    A: [V, clear, mix(0.24, 0.17, smooth(80, 150, v)) * eye, s.life == null ? 1 : s.life],
    K: [s.clock || 0, mix(6.2, 7.4, smooth(40, 120, v)), size, s.seed || 0],
    D: [decay, 0, 0, 0],
    R: [smooth(0.04, 0.3, q) * (1 - smooth(0.86, 1, q)), mix(1.25, 0.62, smooth(0, 1, q)), 1 - smooth(0.4, 0.8, q), 0],
    P,
  };
}

/* Visual rotation rate (rad/s of real time). True eyewall winds at time-lapse
 * speed would alias into a blur, so this is slowed to stay readable, but it
 * still rises with intensity. */
export const spinRate = (v) => 0.12 + 0.42 * smooth(25, 140, v);
