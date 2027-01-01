/* portrait.js: small still pictures of storms for cards and lists.
 *
 * A picture needs its cloud scenes and a moment of GPU time, so the page gets an
 * empty <img> at once and the pictures arrive one by one. Finished ones are kept. */
const done = new Map(); let line = Promise.resolve();

export function portrait(stage, key, pose, span = 9.6) {
  const show = (u) => document.querySelectorAll(`img[data-art="${key}"]`).forEach((e) => { if (!e.src) e.src = u; e.classList.add('in'); });
  line = line.then(async () => {
    if (!done.has(key)) {
      const s = { lat: 21, lon: -48, dir: 0.2, shear: 6, clock: 9, ...pose }; await stage.globe.ready([s]); if (stage.globe.lost) return;
      done.set(key, stage.globe.snapshot(320, 200, { lon: s.lon, lat: s.lat, R: (200 / span) * 57.3, x: 160, y: 100 }, { storms: [s], clouds: 0.8, time: 12, day: 0 }, 1.5).toDataURL('image/jpeg', 0.84));
      await new Promise((r) => setTimeout(r, 30));
    }
    show(done.get(key));
  }).catch(() => {});
  return `<img class="art" data-art="${key}" alt="" width="320" height="200">`;
}
