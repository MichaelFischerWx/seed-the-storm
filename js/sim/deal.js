/* deal.js — basins, where storms tend to form, and how a round is dealt. */
import { bilinear, yearsFor, loadMonth } from './era5.js';
import { integrate, grow, draw, ventilation, kt5, pacCoast, RACE_DAYS } from './model.js';

export const MONTHS = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const MON = MONTHS.map((m) => m.slice(0, 3));

/* term: what a 64+ kt storm is called there. view: lon/lat/half-width (deg). */
export const BASINS = {
  atl: { key: 'atl', name: 'Atlantic', term: 'hurricane', box: [7, 34, -98, -12], view: [-57, 24, 44] },
  epac: { key: 'epac', name: 'East Pacific', term: 'hurricane', box: [8, 24, -138, -92], view: [-119, 19, 36] },
  wpac: { key: 'wpac', name: 'West Pacific', term: 'typhoon', box: [5, 30, 122, 168], view: [139, 22, 38] },
  // Monsoon shear all but shuts the North Indian down from July to September, so
  // its season runs either side of it.
  nio: { key: 'nio', name: 'North Indian', place: 'North Indian Ocean', term: 'cyclone', box: [5, 23, 55, 95], view: [77, 15, 28], season: [6, 10, 10, 11, 11, 12] },
};
export const seasonOf = (b) => b.season || [6, 7, 8, 9, 10, 11];

/* Climatological genesis hot-spots per basin-month: [lat, lon, spread, weight].
 * Approximate and for flavour, e.g. the Atlantic moves Gulf/Caribbean (June) to
 * the main development region off Africa (Aug–Sep) and back (Oct–Nov). */
const GENESIS = {
  atl: {
    6: [[25, -90, 3, 3], [18, -83, 3, 2], [28, -78, 3, 2], [14, -60, 3, 1]],
    7: [[25, -88, 3, 2], [16, -70, 3, 2], [27, -72, 3, 2], [14, -45, 4, 2], [13, -30, 3, 1]],
    8: [[13, -35, 4, 3], [12, -23, 3, 2], [15, -55, 4, 2], [17, -68, 3, 2], [25, -88, 3, 1.5], [27, -68, 3, 1.5]],
    9: [[13, -30, 4, 3], [14, -45, 4, 3], [12, -22, 3, 2], [16, -60, 4, 2], [18, -72, 3, 2], [25, -86, 3, 1.5], [28, -66, 3, 1.5]],
    10: [[15, -80, 3, 3], [13, -83, 3, 2], [18, -68, 3, 2], [27, -70, 3, 2], [25, -90, 3, 1.5], [14, -45, 4, 1]],
    11: [[14, -78, 3, 3], [15, -65, 3, 2], [27, -62, 4, 1.5]],
  },
  epac: {
    6: [[12, -100, 3, 3], [11, -94, 3, 2], [13, -108, 3, 2]],
    7: [[13, -106, 3, 3], [12, -98, 3, 2], [14, -114, 4, 2], [15, -122, 4, 1]],
    8: [[14, -110, 4, 3], [13, -102, 3, 2], [15, -120, 4, 2], [16, -128, 4, 1]],
    9: [[14, -112, 4, 3], [13, -104, 3, 2], [15, -122, 4, 2], [12, -97, 3, 2]],
    10: [[13, -106, 3, 3], [12, -100, 3, 2], [14, -112, 3, 2]],
    11: [[12, -102, 3, 3], [11, -98, 3, 2], [13, -108, 3, 1]],
  },
  wpac: {
    6: [[13, 135, 4, 3], [15, 128, 4, 2], [11, 142, 4, 2], [16, 150, 4, 1]],
    7: [[16, 134, 4, 3], [18, 128, 4, 2], [14, 145, 4, 2], [19, 140, 4, 2], [13, 155, 4, 1]],
    8: [[18, 132, 4, 3], [20, 128, 4, 2], [16, 142, 4, 2], [19, 150, 4, 2], [15, 158, 4, 1]],
    9: [[17, 134, 4, 3], [19, 130, 4, 2], [15, 144, 4, 2], [18, 152, 4, 2], [14, 160, 4, 1]],
    10: [[15, 135, 4, 3], [13, 143, 4, 2], [16, 128, 4, 2], [12, 152, 4, 2], [14, 160, 4, 1]],
    11: [[13, 138, 4, 3], [11, 145, 4, 2], [14, 132, 4, 2], [10, 152, 4, 2]],
  },
  nio: {
    6: [[16, 65, 3, 2], [13, 68, 3, 2], [17, 88, 3, 2], [14, 90, 3, 1]],
    10: [[14, 87, 3, 3], [15, 90, 3, 2], [13, 65, 3, 2], [15, 68, 3, 1]],
    11: [[12, 84, 3, 3], [13, 88, 3, 2], [11, 90, 3, 2], [13, 66, 3, 1]],
    12: [[9, 86, 3, 3], [10, 90, 3, 2], [8, 83, 2, 1], [9, 68, 3, 1]],
  },
};

/* Invented names from nature, any letter of the alphabet, and never a person's
 * name, so a round is not mistaken for a real season. */
const NAMES = `Acorn Agate Alder Almond Anchor Apricot Aspen Atlas Badger Bamboo Basalt Beacon Birch Bison Bramble Briar
Cactus Canyon Cedar Cinder Clover Cobalt Comet Copper Cricket Dapple Domino Dragonfly Driftwood Drizzle Dune Dusk
Echo Eclipse Elk Ember Equinox Everglade Falcon Feather Fennel Fig Fjord Flint Foxglove Frost Galaxy Garnet Geyser Glacier Granite Grove Gull
Harbor Harvest Hawthorn Heron Hickory Horizon Ibis Iceberg Indigo Inlet Ironwood Jackdaw Jaguar Jasper Jetty Juniper Jupiter
Kelp Kestrel Kite Kiwi Koala Krill Lagoon Lantern Larch Lichen Lotus Lunar Lynx Magma Mango Maple Marble Marigold Meadow Meteor Moss
Narwhal Nebula Nectar Nettle Nova Nutmeg Oak Oasis Obsidian Onyx Orbit Orchid Osprey Otter Pebble Pelican Pepper Pine Plum Prairie Puffin
Quail Quartz Quasar Quill Quince Quiver Raven Redwood Reef Rhubarb Ridge Ripple River Saffron Sequoia Shadow Shale Sparrow Spruce Summit Sycamore
Tamarind Teak Thistle Thyme Tide Topaz Tulip Tundra Twilight Umber Umbra Upland Urchin Valley Vapor Velvet Vine Vortex Voyager
Walnut Walrus Whisper Willow Wisteria Wren Xenon Xylem Yarrow Yew Yonder Yucca Zenith Zephyr Zigzag Zinnia Zircon`.split(/\s+/);
const ALIKE = { I: 'J', J: 'I', O: 'Q', Q: 'O', U: 'V', V: 'U', M: 'W', W: 'M' };             // badges that are hard to tell apart

/* n names with different first letters, in alphabetical order like a real season's list.
 * taken: a letter some other badge already wears. */
export function christen(r, n, used, taken) {
  const by = {}, out = []; for (const x of NAMES) if (!used || !used.has(x)) (by[x[0]] = by[x[0]] || []).push(x);
  let L = Object.keys(by).filter((k) => k !== taken);
  while (out.length < n) { const k = pick(r, L); out.push(pick(r, by[k])); L = L.filter((x) => x !== k && x !== ALIKE[k]); }
  return out.sort();
}

export function hash(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function rng(a) { return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = (r, a) => a[(r() * a.length) | 0];
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r());

export function isWarmOcean(env, lat, lon) {
  const k = bilinear(env.sst.values, env.sst.grid, lat, lon), l = bilinear(env.land.values, env.land.grid, lat, lon);
  return k === k && k - 273.15 > 25 && !(l > 0.35);
}
/* Seeds sit on a 0.001 degree grid, the precision of a shared link, so a link
 * regrows exactly the storm that was shared. */
export const grid3 = (x) => Math.round(x * 1000) / 1000;
function candidate(r, env, basin) {
  const blobs = GENESIS[basin.key][env.month], tot = blobs.reduce((s, b) => s + b[3], 0);
  let x = r() * tot, b = blobs[0]; for (const q of blobs) { x -= q[3]; if (x <= 0) { b = q; break; } }
  const lat = grid3(b[0] + gauss(r) * b[2]), lon = grid3(b[1] + gauss(r) * b[2]), [a0, a1, o0, o1] = basin.box;
  if (lat < a0 || lat > a1 || lon < o0 || lon > o1 || !isWarmOcean(env, lat, lon) || (basin.key === 'epac' && lon > pacCoast(lat))) return null;   // the Bay of Campeche is another ocean
  return { lat, lon };
}
const GENESIS_VENT = 0.16;
const apart = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));

/* How big a storm looks, relative to an average one: tiny to sprawling, larger on
 * average in the West Pacific and smaller in the East. For the pictures only. */
const GIRTH = { atl: 1, epac: 0.85, wpac: 1.1, nio: 0.92 };
export const sizeOf = (seed, basin) => GIRTH[basin] * Math.max(0.7, Math.min(1.4, Math.exp(0.36 * (draw(seed, 90) + draw(seed, 91) + draw(seed, 92) - 1.5))));

/* Which year-month and start day. Dates come from what the pack holds, and the
 * start leaves 15 days of the same month ahead of it. */
export async function drawDate(r, month) {
  const years = await yearsFor(month);
  return { year: pick(r, years), month, dayFrac: r() };
}
export const startIndex = (env, dayFrac) => Math.floor(dayFrac * Math.max(1, env.nDays - RACE_DAYS));

/* Deal four storms worth arguing about. We grow a pool of plausible seeds, then
 * keep the foursome with a clear winner and a spread of fates. One deal in five
 * is a trap, where the storm starting in the calmest air still loses; any more
 * and the game would teach people to distrust low shear. */
export function deal(r, env, basin, frac, used) {
  let best = null, top = 0;
  for (let t = 0; t < 8; t++) {
    env.start = startIndex(env, t ? r() : frac);
    const d = tryDeal(r, env, basin, 4, used), pk = d.length === 4 ? Math.max(...d.map((s) => s.peakV)) * (hostile(d) ? 0.6 : 1) : 0;
    if (pk > top) { top = pk; best = { d, start: env.start }; }
    if (top >= 60) break;
  }
  if (best) env.start = best.start;
  return { storms: best ? best.d : [], top };
}
/* A whole round: date, weather, storms. In a quiet month nothing may grow on any
 * start day; then try another year rather than ask people to rank four duds. */
export async function dealRound(r, key, month, onProgress, used) {
  const basin = BASINS[key]; let pick = null;
  for (let t = 0; t < 4; t++) {
    const d = await drawDate(r, month), env = await loadMonth(d.year, month, onProgress); env.basin = key; env.atlantic = key === 'atl';
    const { storms, top } = deal(r, env, basin, d.dayFrac, used);
    if (storms.length && (!pick || top > pick.top)) pick = { env, storms, top, start: env.start, tries: t };
    if (pick && pick.top >= 52) break;
  }
  if (!pick) throw new Error('no storms could form here');
  pick.env.start = pick.start; return pick;
}
/* No one can start in shear that tears storms apart: nothing to choose between. */
const hostile = (set) => set.every((s) => s.track[0].shear > 28);
function tryDeal(r, env, basin, n, used) {
  const tricky = r() < 0.2, goal = 78 + 72 * r();            // the winner's peak to aim for, so no one category is a safe call
  const pool = [];
  for (let t = 0; t < 900 && pool.length < 26; t++) {
    const c = candidate(r, env, basin); if (!c || pool.some((p) => apart(p.seed, c) < 1.5)) continue;
    // Real storms are picky about where they form: at their birthplaces, dry air
    // and shear do about a third of the damage they do at a random warm spot.
    // Favor such places, but let some doomed ones through.
    const res = integrate(env, c); if (res.track.length < 40 || res.track[0].shear > 40) continue;   // nothing is born in shear like that
    const q = GENESIS_VENT / ventilation(res.track[0]); if (r() > q * q) continue;
    pool.push(res);
  }
  if (pool.length < n) return [];
  // How good a foursome is to play, 0 to about 3.5.
  const merit = (set, whim) => {
    const pk = set.map((s) => kt5(s.peakV)).sort((a, b) => b - a), first = set.map((s) => s.track[0]);
    const win = set.reduce((a, b) => (b.peakV > a.peakV ? b : a));
    const calm = Math.min(...first.map((p) => p.shear)), trap = (win.track[0].shear > calm + 4) === tricky ? 1 : 0;
    return 1.3 * (1 - Math.min(1, Math.abs(pk[0] - goal) / 55)) + 0.7 * Math.min(1, (pk[0] - pk[1]) / 15) + 0.25 * Math.min(1, (pk[1] - pk[3]) / 35) + 0.45 * Math.min(1, pk[2] / 70) + 0.3 * trap + 0.6 * whim - (hostile(set) ? 1.2 : 0);
  };
  const sets = [];
  for (let t = 0; t < 70; t++) {
    const set = []; for (let k = 0; k < 40 && set.length < n; k++) { const c = pick(r, pool); if (!set.includes(c) && set.every((s) => apart(s.seed, c.seed) > (k < 25 ? 7 : 4.5))) set.push(c); }
    if (set.length < n) continue;
    const whim = r(); sets.push({ set, whim, q: merit(set, whim) });
  }
  // The pool was grown one storm at a time. Together, neighbors steer and chill each
  // other, so regrow the best few as a group and choose on what really happens.
  let best = null;
  for (const { set, whim } of sets.sort((a, b) => b.q - a.q).slice(0, 4)) {
    const seeds = set.map((s) => s.seed).sort((a, b) => a.lon - b.lon), G = grow(env, seeds);   // west to east, so A..D reads across the map
    if (G.some((s) => s.track.length < 40)) continue;
    const q = merit(G, whim); if (!best || q > best.q) best = { G, q };
  }
  if (!best) return [];
  const names = christen(r, best.G.length, used), cast = (r() * 1000) | 0;
  return best.G.map((res, i) => ({ ...res, i, letter: names[i][0], name: names[i], kin: names, look: r(), cast: cast + i, size: sizeOf(res.seed, basin.key) }));
}
