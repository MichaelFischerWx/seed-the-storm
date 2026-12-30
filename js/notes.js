/* notes.js — field notes: short lessons earned by seeing the thing happen. */
import { store, modal, esc, icon, track, $$ } from './ui/kit.js';

/* look: how to pose the storm for the note's picture. */
export const NOTES = [
  { id: 'fuel', t: 'Warm water is the fuel', how: 'Make your first forecast', look: { v: 95, shear: 6 },
    b: 'A hurricane is a heat engine. Seawater evaporates into the wind, condenses into cloud, and releases the heat that drives the storm. The rule of thumb is water of about 26.5 °C (80 °F) or warmer, and a deep layer of it, because the storm stirs up whatever lies beneath.' },
  { id: 'shear', t: 'Shear tilts storms apart', how: 'See a storm run into strong shear', look: { v: 60, shear: 34 },
    b: 'Wind shear is the change in wind between the lower and upper atmosphere. It tips the storm over, lets in dry air, and shoves the thunderstorms to one side, usually downwind of the shear and to its left. On satellite, the low-level swirl can end up out in the open, with its clouds off to the side.' },
  { id: 'dry', t: 'Dry air gets in the cracks', how: 'See a storm run into dry air', look: { v: 55, shear: 18, m: 0.22 },
    b: 'Thunderstorms need moist air several kilometers up. When dry air, often from the Sahara or behind a front, reaches the core, rain falls into it and evaporates, and the chilled air sinks and smothers new storms. A strong, upright storm can wall dry air out. Shear is what lets it in, so the two do the most damage together.' },
  { id: 'wake', t: 'Storms cool their own water', how: 'See a hurricane churn up cold water', look: { v: 100, shear: 7 },
    b: 'A hurricane’s winds stir the sea and mix cold water up from below, often cooling the surface by several degrees. A fast storm outruns that cold wake. A slow one sits in it. What matters is how deep the warm layer goes, which is why the deep, warm Caribbean can feed storms that the thin warm layer off Mexico cannot.' },
  { id: 'ri', t: 'Rapid intensification', how: 'See a storm gain 30 kt in a day', look: { v: 120, shear: 5 },
    b: 'Forecasters call it rapid intensification when peak winds climb at least 30 kt (35 mph) in 24 hours. It takes warm water, low shear and moist air together, and it remains one of the hardest things to predict, because so much depends on small features in the storm’s core.' },
  { id: 'eye', t: 'Reading the eye', how: 'See a storm reach Category 3', look: { v: 135, shear: 4 },
    b: 'In a strong hurricane, air sinks through the center, warming and drying as it goes, which clears a hole in the clouds. The ring around it, the eyewall, holds the strongest winds. A small, clear, round eye inside cold, smooth cloud is one of the surest signs of a powerful storm.' },
  { id: 'erc', t: 'Trading one eyewall for another', how: 'See a storm grow a second eyewall', look: { v: 128, shear: 4, ring: 0.42 },
    b: 'The strongest storms often grow a second ring of thunderstorms outside the first. It takes the inflow for itself, the old eyewall starves, and the winds drop for a day or so. If the new ring then tightens over warm water, the storm can come back as strong as before, with a wider eye and a wider wind field. The timing is still very hard to forecast.' },
  { id: 'dance', t: 'When storms meet', how: 'See two storms affect each other', look: { v: 85, shear: 8 },
    b: 'Two storms within about 1,400 km start to swing around each other, counter-clockwise in the Northern Hemisphere. It is called the Fujiwhara effect, after the Japanese meteorologist who described it in the 1920s. Get close enough and the stronger one can absorb the weaker. Even far apart they can touch: a storm that crosses the cold wake of an earlier one finds less heat.' },
  { id: 'limit', t: 'Every ocean has a ceiling', how: 'See a storm reach 85% of its potential', look: { v: 150, shear: 3 },
    b: 'Potential intensity is the strongest a storm could get given the ocean’s warmth and the temperature high above. The Ocean layer maps it. Most storms never come close, because shear, dry air, land and their own churned-up cold water hold them back.' },
  { id: 'land', t: 'Landfall cuts the power', how: 'See a hurricane make landfall', look: { v: 75, shear: 10, decay: 0.55 },
    b: 'Over land, a storm loses the evaporation that feeds it, and peak winds can fall by about half within a day. The danger does not fade as fast. In the United States, water (storm surge and inland flooding) causes most of the direct deaths, sometimes days after landfall and far from the coast.' },
  { id: 'curve', t: 'The great turn north', how: 'See a storm curve back to the east', look: { v: 85, shear: 20, lat: 37 },
    b: 'Tropical storms usually ride the trade winds west along the south side of the subtropical high. Where that high weakens or ends, they bend north, then get caught by the mid-latitude westerlies and swept back east. The timing of that turn often decides who gets hit.' },
  { id: 'cool', t: 'Cold water, quiet end', how: 'See a storm drift over cool water', look: { v: 50, shear: 16, decay: 0.5 },
    b: 'Away from the tropics the fuel runs out. Over cool water a storm’s thunderstorms collapse and its cloud tops warm, even with little shear. Many then turn into ordinary mid-latitude storms, which draw their energy from contrasts between warm and cold air instead.' },
  { id: 'cat5', t: 'The rarest storms', how: 'See a Category 5', look: { v: 155, shear: 3 },
    b: 'Category 5 means sustained winds of at least 137 kt (157 mph). Only a small fraction of tropical storms ever get there. Everything has to line up: very warm water, almost no shear, moist air, and enough days before land gets in the way.' },
  { id: 'ace', t: 'Strongest is not longest', how: 'See a weaker storm produce the most energy', look: { v: 80, shear: 12 },
    b: 'Accumulated Cyclone Energy (ACE) adds up the square of a storm’s peak wind every six hours for as long as it is at least a tropical storm. A long-lived Category 2 can out-score a Category 4 that flares for a day, so scientists use ACE to compare whole seasons.' },
  { id: 'names', t: 'Hurricane, typhoon, cyclone', how: 'Play a round outside the Atlantic', look: { v: 125, shear: 6 },
    b: 'They are the same kind of storm. It is a hurricane in the Atlantic and eastern Pacific, a typhoon in the western North Pacific, and a cyclone in the Indian Ocean and South Pacific. The western North Pacific is the busiest basin on Earth.' },
  { id: 'monsoon', t: 'A season with a gap', how: 'Play a North Indian round', look: { v: 90, shear: 22 },
    b: 'The North Indian Ocean has two storm seasons, one before the summer monsoon and one after. In between, the water is warm but the monsoon’s winds blow in opposite directions at low and high levels. That is extreme shear, and it shuts storms down.' },
];

export const have = () => new Set(store.get().notes || []);
/* Returns the notes that were new, at most `max` at a time so each gets read. */
export function unlock(ids, max = 9) {
  const h = have(), fresh = ids.filter((i) => !h.has(i)).slice(0, max); if (fresh.length) { store.set({ notes: [...h, ...fresh] }); fresh.forEach((i) => track('note_unlock', { id: i })); }
  return fresh.map((i) => NOTES.find((n) => n.id === i));
}
/* What this round showed. */
export function earned(storms, F, env) {
  const ids = ['fuel'], any = (f) => storms.some((s, i) => f(s, F[i]));
  if (any((s, f) => f.shearHr > 0 && s.track[f.shearHr].v >= 34)) ids.push('shear');
  if (any((s, f) => f.dryHr > 0 && s.track[f.dryHr].v >= 34)) ids.push('dry');
  if (any((s, f) => f.wakeHr > 0)) ids.push('wake');
  if (any((s, f) => f.ri >= 30)) ids.push('ri');
  if (any((s, f) => f.cat >= 4)) ids.push('eye');
  if (any((s, f) => f.ercHr > 0)) ids.push('erc');
  if (any((s, f) => f.pairHr >= 0 || f.trailHr > 0 || s.end === 'merged')) ids.push('dance');
  if (any((s, f) => f.ceiling >= 0.85)) ids.push('limit');
  if (any((s, f) => f.landHr > 0 && f.landV >= 64)) ids.push('land');
  if (any((s, f) => f.turnHr > 0)) ids.push('curve');
  if (any((s, f) => f.coolHr > 0 && s.track[f.coolHr].v >= 34)) ids.push('cool');
  if (any((s, f) => f.cat >= 6)) ids.push('cat5');
  const mv = storms.reduce((a, b) => (b.peakV > a.peakV ? b : a)), ma = storms.reduce((a, b) => (b.ace > a.ace ? b : a)); if (mv !== ma) ids.push('ace');
  if (env.basin !== 'atl') ids.push('names'); if (env.basin === 'nio') ids.push('monsoon');
  return ids;
}

const art = new Map();
async function picture(stage, n) {
  if (!art.has(n.id)) {
    const lat = n.look.lat || 21, lon = -48, pose = { lat, lon, dir: 0.2, clock: 9 + n.id.length * 2.3, seed: (n.id.charCodeAt(0) % 10) / 10, cast: NOTES.indexOf(n) * 3, ...n.look }; await stage.globe.ready([pose]);
    art.set(n.id, stage.globe.snapshot(320, 180, { lon, lat, R: 180 / 9.6 * 57.3, x: 160, y: 90 }, { storms: [pose], clouds: 0.8, time: 12, day: 0 }, 1.5).toDataURL('image/jpeg', 0.82));
  }
  return art.get(n.id);
}
/* Pictures need their cloud plates and a moment of GPU time, so they arrive one by one after the cards. */
let line = Promise.resolve();
const frame = (stage, n) => {
  line = line.then(() => picture(stage, n)).then((u) => { document.querySelectorAll(`img[data-art="${n.id}"]`).forEach((e) => { e.src = u; e.classList.add('in'); }); return new Promise((r) => setTimeout(r, 30)); }).catch(() => {});
  return `<img data-art="${n.id}" alt="" width="320" height="180">`;
};
export function noteCard(stage, n, fresh) { return `<article class="note ${fresh ? 'fresh' : ''}">${frame(stage, n)}<div><h3>${esc(n.t)}</h3><p>${esc(n.b)}</p></div></article>`; }
export function openNotes(stage) {
  const h = have();
  modal(`<h2>Field notes</h2><p class="sub">You have ${h.size} of ${NOTES.length}. Watch for these in a round, up to two at a time.</p><div class="notes">${NOTES.map((n) => (h.has(n.id) ? noteCard(stage, n) : `<article class="note locked"><div class="ph">${frame(stage, n)}${icon('lock')}</div><div><h3>${esc(n.t)}</h3><p>${esc(n.how)} to unlock.</p></div></article>`)).join('')}</div>`, 'wide');
}
