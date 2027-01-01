/* stage.js — everything behind the interface: camera, storms, windows, ink.
 *
 *   #sky  WebGL canvas (globe.js), full viewport
 *   #ink  2D canvas on top for wind particles, tracks and pointer input
 *   #marks  DOM labels pinned to places on the globe
 *
 * Screens never draw. They set state here (storms, layer, tracks, marks) and
 * place two kinds of empty element: #frame, the hole the map should be centred
 * in, and any number of [data-window] boxes that get their own live close-up.
 */
import { Globe, projector, unproject, project } from './gfx/globe.js';
import { spinRate, smooth } from './gfx/look.js';
import { steerAt } from './sim/era5.js';
import { packEnv, packMpi } from './sim/env.js';
import { RACE_DAYS } from './sim/model.js';

const RAD = Math.PI / 180;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a, b, t) => a + (b - a) * t;
const wrap = (d) => ((d + 540) % 360) - 180;
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Rough GPU budget. Phones get fewer pixels per point; the adaptive quality
 * loop then trims further if frames still run long. */
export const HEAD = 0.65, SUNWARD = -1.35;   // beside a storm the camera looks north-east, away from the evening sun; or west, with the sun on the water and the towers edged in light
export const SUN = [-0.62, 0.42, 0.66], LOW_SUN = [-0.89, 0.13, 0.44], DUSK = [-0.954, 0.256, 0.156];   // east, north, up: morning on the map; late afternoon and sunset beside a storm
const MOBILE = matchMedia('(pointer: coarse)').matches;
const MAX_DPR = MOBILE ? 1.75 : 1.5;

export class Stage {
  constructor(sky, ink, marks) {
    this.globe = new Globe(sky); this.ink = ink; this.ctx = ink.getContext('2d'); this.marksEl = marks;
    this.cam = { lon: -58, lat: 16, R: 300, x: 0, y: 0, tilt: 0, head: 0, persp: 0, near: 0 };
    this.frame = { x: 0, y: 0, w: innerWidth, h: innerHeight };
    this.storms = []; this.tracks = []; this.marks = []; this.windows = [];
    this.view = { ir: 0, layer: 1, layerMix: 0, day: 0, clouds: 1, night: 0, dim: 1 };
    this.goal = { ir: 0, layer: 0, clouds: 1, night: 0, dim: 1 };
    this.wind = false; this.env = null; this.time = 40; this.parts = []; this.onTick = null; this.onTap = null;
    this.drift = 0; this.free = false; this.orbit = false; this.sizeBoost = null;
    this.sun = [...SUN]; this.sunGoal = SUN;
    this._ms = 16; this._long = 0; this.cap = MAX_DPR; this._bind(); this.resize();
    addEventListener('resize', () => this.resize());
    this._last = performance.now();
    const loop = (t) => { this._raf = requestAnimationFrame(loop); this._tick(t); };
    this._raf = requestAnimationFrame(loop);
  }

  resize() {
    const w = innerWidth, h = innerHeight, d = this._dpr(), di = Math.min(devicePixelRatio || 1, 2);
    this.w = w; this.h = h; this.globe.resize(w, h, d);
    this.ink.width = Math.round(w * di); this.ink.height = Math.round(h * di); this.di = di; this.parts = [];
    this.layout(true);
  }

  /* Re-measure #frame and re-aim. Called by screens after they change the DOM. */
  layout(snap) {
    const el = document.getElementById('frame'); if (!el) return;
    const r = el.getBoundingClientRect(); if (r.width < 10 || r.height < 10) return;
    this.frame = { x: r.left, y: r.top, w: r.width, h: r.height };
    if (this.aim) this.fly(this.aim, snap ? 0 : 700);
  }

  // ---- camera --------------------------------------------------------------
  /* aim: { lon, lat, half } half = degrees from centre to the nearer frame edge,
   *   or { points: [{lat,lon}], pad, min, max, floor, sag }, or { globe: k } for the whole disc.
   *   tilt / head (radians) lean the camera toward the horizon and turn it, turn keeps
   *   it circling (radians a second), fy moves the target up or down the frame. */
  _solve(aim) { return { tilt: aim.tilt || 0, head: aim.head || 0, persp: aim.tilt ? 1 : 0, ...this._aimAt(aim) }; }
  _aimAt(aim) {
    const f = this.frame, x = f.x + f.w / 2, y = f.y + f.h / 2;
    if (aim.globe) return { lon: aim.lon, lat: aim.lat, R: Math.min(f.w, f.h) * 0.5 * aim.globe, x: x + (aim.dx || 0) * f.w, y: y + (aim.dy || 0) * f.h };
    if (aim.points) {
      const P = aim.points, ref = P[0].lon; let a = 90, b = -90, c = 999, d = -999;
      for (const p of P) { const o = ref + wrap(p.lon - ref); a = Math.min(a, p.lat); b = Math.max(b, p.lat); c = Math.min(c, o); d = Math.max(d, o); }
      const lat = (a + b) / 2, lon = (c + d) / 2, pj = projector({ lon, lat, R: 1, x: 0, y: 0 }), o = {}; let mx = 0.02, my = 0.02;
      for (const p of P) { pj(p.lon, p.lat, o); mx = Math.max(mx, Math.abs(o.x)); my = Math.max(my, Math.abs(o.y)); }
      const pad = aim.pad == null ? 40 : aim.pad;
      let R = Math.min((f.w / 2 - pad) / mx, (f.h / 2 - pad) / my);
      const deg = R * RAD; R = Math.max(aim.min || 3, Math.min(aim.max || 30, deg)) / RAD;
      let up = lat; if (aim.floor != null) { const z = R * RAD, low = lat - f.h / 2 / z, slack = Math.max(0, (f.h / 2 - pad) / z - (b - a) / 2) * (aim.sag || 1); if (low < aim.floor) up = lat + Math.min(aim.floor - low, slack); }   // a tall frame looks north, not at empty sea in the other hemisphere
      return { lon, lat: Math.max(2, Math.min(50, up)), R, x, y };
    }
    return { lon: aim.lon, lat: aim.lat, R: Math.min(f.w, f.h * 1.35) / 2 / Math.sin(aim.half * RAD), x, y: y + (aim.fy || 0) * f.h };
  }
  fly(aim, ms = 1400) {
    this.aim = aim; this.free = false; const to = this._solve(aim);
    if (ms <= 0 || reducedMotion() || !this._drawn) { Object.assign(this.cam, to); this._lens(); this.trip = null; this.parts = []; return; }
    const from = { ...this.cam }, dl = wrap(to.lon - from.lon);
    const far = Math.min(1, (Math.abs(dl) + Math.abs(to.lat - from.lat)) / 90);
    this.trip = { t: 0, ms: ms * (1 + far * 0.6), from, to, dl, dip: far };
  }
  /* Fly down beside a storm: a window seat, with the horizon in view. */
  beside(s, ms, { half = 3.7, tilt = 1.1, turn = 0.05, fy = 0.05, head = HEAD, dusk = false } = {}) {
    this.sunGoal = dusk ? DUSK : LOW_SUN; this.goal.night = dusk ? 1 : 0;
    this.fly({ lon: s.lon, lat: s.lat, half: half * (s.size || 1), tilt, head, turn, fy }, ms);
  }
  _camera(dt) {
    const T = this.trip, c = this.cam;
    if (T) {
      T.t = Math.min(1, T.t + dt / T.ms); const k = ease(T.t);
      c.lon = wrap(T.from.lon + T.dl * k); c.lat = lerp(T.from.lat, T.to.lat, k);
      const pull = 1 - 0.55 * T.dip * Math.sin(Math.PI * k);                     // pull back to space on long hops
      c.R = Math.exp(lerp(Math.log(T.from.R), Math.log(T.to.R), k)) * pull; c.x = lerp(T.from.x, T.to.x, k); c.y = lerp(T.from.y, T.to.y, k);
      c.tilt = lerp(T.from.tilt, T.to.tilt, k); c.head = lerp(T.from.head, T.to.head, k); c.persp = lerp(T.from.persp, T.to.persp, k);
      if (T.t >= 1) this.trip = null;
    } else if (c.tilt && this.aim && this.aim.turn && !reducedMotion()) c.head += (this.aim.turn * dt) / 1000;
    else if (this.drift && !this.free && !reducedMotion()) c.lon = wrap(c.lon + (this.drift * dt) / 1000);
  }
  /* A steady field of view: the closer the map, the nearer the camera. */
  _lens() { const c = this.cam; c.near = c.persp ? (c.persp * c.R) / Math.max(this.w, this.h) : 0; }
  px(lat, lon, up) { return project(this.cam, lon, lat, up); }
  get degPx() { return this.cam.R * RAD; }

  _bind() {
    const el = this.ink, P = new Map(); let moved = 0, pinch = 0;
    const local = (e) => ({ x: e.clientX, y: e.clientY });
    el.addEventListener('pointerdown', (e) => { P.set(e.pointerId, local(e)); moved = 0; el.setPointerCapture(e.pointerId); pinch = 0; });
    el.addEventListener('pointermove', (e) => {
      const p = P.get(e.pointerId); if (!p) return; const q = local(e), dx = q.x - p.x, dy = q.y - p.y; P.set(e.pointerId, q);
      moved += Math.abs(dx) + Math.abs(dy);
      if (this.cam.tilt) { if (this.orbit && !this.trip) { const c = this.cam; this.aim = { ...this.aim, turn: 0 }; c.head -= dx * 0.006; c.tilt = Math.max(0.3, Math.min(1.24, c.tilt - dy * 0.004)); } return; }
      if (!this.interactive || moved < 5) return;
      if (P.size === 2) {
        const [a, b] = [...P.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) this.zoom(d / pinch); pinch = d;
      } else { this.trip = null; this.free = true; const k = 1 / this.degPx; this.cam.lon = wrap(this.cam.lon - (dx * k) / Math.max(0.4, Math.cos(this.cam.lat * RAD))); this.cam.lat = Math.max(-5, Math.min(58, this.cam.lat + dy * k)); }
    });
    const up = (e) => { if (P.delete(e.pointerId) && moved < 6 && this.onTap && e.type === 'pointerup') { const q = unproject(this.cam, e.clientX, e.clientY); if (q) this.onTap(q, e); } pinch = 0; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => { if (!this.interactive || this.cam.tilt) return; e.preventDefault(); this.zoom(Math.exp(-e.deltaY * 0.0014)); }, { passive: false });
  }
  zoom(k) { this.trip = null; this.free = true; const m = Math.min(this.frame.w, this.frame.h); this.cam.R = Math.max(m * 0.45, Math.min(m * 9, this.cam.R * k)); }

  // ---- layers & data -------------------------------------------------------
  /* Each round's weather brings its own background sky, always the same one for the same date. */
  setEnv(env) { this.env = env; const k = Math.sin((env.year || 0) * 12.9898 + (env.month || 0) * 78.233 + (env.start || 0) * 3.7) * 43758.5453; this.view.sky = k - Math.floor(k); this.globe.setEnv(packEnv(env, RACE_DAYS + 2)); this.globe.setMpi(packMpi(env)); this.parts = []; }
  /* Fetch the cloud pictures these storms will need: the opening ones first (the
   * promise waits for those, briefly), then the rest of their lives. */
  dress(storms) {
    const at = (h) => storms.map((s) => stormAt(s, h)), g = this.globe, rest = () => g.ready([...Array(16)].flatMap((_, k) => at(k * 24 + 12)));
    return Promise.race([g.ready(at(0)).then(() => { rest(); }), new Promise((r) => setTimeout(r, 5000))]);
  }
  /* mode: 'sat' | 'ir' | 'shear' | 'air' | 'ocean' */
  setMode(mode) { this.mode = mode; this.goal.ir = mode === 'ir' ? 1 : 0; const L = { shear: 1, ocean: 2, air: 3 }[mode] || 0; if (L) { if (this.goal.layer === 0 || this.view.layerMix < 0.02) this.view.layer = L; } this.goal.layer = L; }

  // ---- frame ---------------------------------------------------------------
  _tick(now) {
    // Phones: a scenic view that only drifts needs half the frames. It spares the battery.
    const idle = MOBILE && this.cam.tilt > 0.3 && !this.trip && !this.onTick && !this.orbit; if (idle && !this.globe.blank && (this._odd = !this._odd)) return;
    const raw = (now - this._last) / (idle ? 2 : 1), gap = now - this._last; this._last = now; if (document.hidden || this.paused) return;
    // One long frame is a hitch, so ease over it; several in a row are a slow computer, so keep to the real clock.
    const dt = Math.min(gap > 110 && this._gap > 110 ? 700 : 110, gap), v = this.view, g = this.goal; this._gap = gap;
    if (this.onTick) this.onTick(dt);
    this._camera(dt); this._lens();
    this.time += (dt / 1000) * (this.timeRate == null ? 1 : this.timeRate);
    const k = 1 - Math.exp(-dt / 160);
    this._gust = lerp(this._gust || 0, this.wind ? 1 : 0, k); for (const p of ['ir', 'clouds', 'night', 'dim']) v[p] = Math.abs(g[p] - v[p]) < 0.002 ? g[p] : lerp(v[p], g[p], k);
    v.sun = this.sun = this.sun.map((x, i) => lerp(x, this.sunGoal[i], k * 0.3));
    if (g.layer && g.layer !== v.layer) { v.layerMix = lerp(v.layerMix, 0, Math.min(1, k * 1.6)); if (v.layerMix < 0.06) v.layer = g.layer; } else v.layerMix = lerp(v.layerMix, g.layer ? 1 : 0, k);
    for (const s of this.storms) s.clock = (s.clock == null ? (s.seed || 0) * 20 : s.clock) + spinRate(s.v) * (dt / 1000) * (reducedMotion() ? 0.25 : 1);

    // Real storms are small on a basin map; enlarge them until they read.
    const boost = this.sizeBoost != null ? this.sizeBoost : Math.max(1, Math.min(1.6, 11 / this.degPx));
    v.bolt = this._lightning(dt);
    // Open on darkness and bring the Earth up once its picture is here, or after four seconds regardless.
    if (!(this._up >= 1)) { this._born = this._born || now; if (this.globe.painted || now - this._born > 9000) { document.body.classList.add('lit'); this._up = reducedMotion() ? 1 : Math.min(1, (this._up || 0) + dt / 700); } v.fade = (this._up || 0) ** 2 * (3 - 2 * (this._up || 0)); }
    this._adapt(raw);                                  // before drawing: a resized canvas is an empty one
    const main = this.storms.map((s) => ({ ...s, size: Math.min(2.5, (s.size || 1) * boost) }));
    const cut = this.scene;                             // the Lab's cutaway takes over the picture once it has faded in
    if (!cut || cut.mix < 1) this.globe.render({ x: 0, y: 0, w: this.w, h: this.h }, this.cam, { ...v, dim: v.dim * (1 - 0.24 * this._gust * (1 - v.layerMix)), storms: main, time: this.time }); if (cut) cut.draw(dt); this.globe.blank = false; if (this.after) this.after(dt);
    for (const w of this.windows) {
      const r = w.el.getBoundingClientRect(); if (r.width < 8 || r.bottom < 0 || r.top > this.h) continue;
      const s = w.storm(); if (!s) continue;
      const span = w.span || 10.5, R = (Math.min(r.width, r.height * (w.fit || 1.25)) / span) / RAD;
      this.globe.render({ x: r.left, y: r.top, w: r.width, h: r.height }, { lon: s.lon, lat: s.lat, R, x: r.left + r.width * (w.ax || 0.5), y: r.top + r.height * (w.ay || 0.5) },
        { ...v, layer: 0, layerMix: 0, dim: 1, ir: w.ir != null ? w.ir : v.ir, storms: w.only ? [s] : this._alone(s), time: this.time, round: w.round || 0, quality: 0.85 });
    }
    this._drawn = true;
    this._draw(dt); if (cut) { cut.ink(this.ctx, dt); if (!cut.goal && cut.mix <= 0) this.scene = null; } this._place();
  }

  /* A close-up belongs to one storm: neighbors that would show in its window fade out. */
  _alone(s) {
    const c = Math.cos(s.lat * RAD), life = (q) => { const d = Math.hypot(q.lat - s.lat, wrap(q.lon - s.lon) * c), t = Math.max(0, Math.min(1, (d - 9) / 5)); return t * t * (3 - 2 * t); };
    return this.storms.map((q) => (q === s || (q.lat === s.lat && q.lon === s.lon) ? q : { ...q, life: q.life * life(q) }));
  }

  /* Now and then a tall cloud near the storm lights up from inside. Evening only, small and brief. */
  _lightning(dt) {
    if (this.view.night < 0.5 || !this.cam.tilt || !this.storms[0] || reducedMotion()) return null;
    const b = this.bolt || (this.bolt = { t: 0, next: 1500, hits: [] }); b.t += dt;
    if (b.t > b.next) {
      const s = this.storms[0], a = Math.random() * 6.283, r = 1.4 + 6 * Math.random() ** 1.3, late = 90 + 140 * Math.random();
      Object.assign(b, { t: 0, next: 500 + 2300 * Math.random(), lat: s.lat + r * Math.sin(a), lon: s.lon + (r * Math.cos(a)) / Math.cos(s.lat * RAD), hits: [[0, 0.55 + 0.45 * Math.random()], [late, 0.4 + 0.6 * Math.random()]] });
    }
    const w = b.hits.reduce((m, [h, k]) => (b.t >= h ? Math.max(m, k * Math.exp(-(b.t - h) / 85)) : m), 0); return w > 0.02 ? [b.lon, b.lat, w] : null;
  }
  /* Keep the frame rate up. First trim the cloud pass, then the canvas itself;
   * give the clouds back when there is room. One long frame is a hiccup (or a tab
   * coming back), three in a row is a slow device. */
  _dpr() { const d = devicePixelRatio || 1; return Math.min(this.fine && d < 1.5 ? 1.5 : d, this.cap); }
  _adapt(ms) {
    if (ms > 250) { if (++this._long < 3) return; this._ms = 60; this._n = 45; } else this._ms = lerp(this._ms, ms, 0.08);
    this._long = 0; this._n = (this._n || 0) + 1;
    if (this._n < (this._ms > 50 ? 12 : 45)) return;
    const q = this.globe.quality;
    if (this.fine && this._ms > 19.5) { this.fine = false; this.globe.resize(this.w, this.h, this._dpr()); this._n = 0; return; }
    if (this._ms > 30 && q <= 0.4) this.globe.plain = true;                    // struggling: skip the finishing lens from here on
    if (this._ms > 26 && q > 0.36) { this.globe.quality = Math.max(0.36, q * (this._ms > 50 ? 0.7 : 0.86)); this._n = 0; }
    else if (this._ms > 34 && this.cap > 0.7) { this.cap = Math.max(0.7, this.cap * 0.8); this.globe.resize(this.w, this.h, this._dpr()); this._n = 0; }
    else if (this._ms < 17.6 && q < 1) { this.globe.quality = Math.min(1, q * 1.05); this._n = 15; }
    // A slow spell (a busy phone, a loading page) should not leave the picture soft for good.
    else if (this._ms < 17.6 && this.cap < MAX_DPR && (this._lifts || 0) < 3) { this._n = 0; if ((this._calm = (this._calm || 0) + 1) > 4) { this._calm = 0; this._lifts = (this._lifts || 0) + 1; this.cap = Math.min(MAX_DPR, this.cap * 1.3); this.globe.resize(this.w, this.h, this._dpr()); } }
    // Ordinary desktop screens: when all runs smoothly, try finer pixels once for clean cloud edges.
    else if (this._ms < 17.6 && !MOBILE && !this._tried && (devicePixelRatio || 1) < 1.5) { this._n = 0; if ((this._calm = (this._calm || 0) + 1) > 4) { this._tried = this.fine = true; this.globe.resize(this.w, this.h, this._dpr()); } }
  }

  _draw(dt) {
    const c = this.ctx, d = this.di; c.restore(); c.save(); c.setTransform(d, 0, 0, d, 0, 0); this._hole(c);
    c.clearRect(0, 0, this.w, this.h); if (this.cam.tilt > 0.35) return;               // lines, streaks and badges belong to the map, not to the window seat
    if (this.dots) this._dots(c); if (this.zone) this._zone(c); this._lines(c); this._ties(c); if (this.wind && this.env && !(this.trip && this.trip.dip > 0.2)) this._streaks(dt);   // hidden only while the camera flies far
  }
  /* dots: { list: [{ lat, lon, k: 0..1, color }], shown, step } — one per spot on the map, its
   * size and color saying how much a storm made from there. */
  _dots(c) {
    const D = this.dots, pj = projector(this.cam), a = {}, r = Math.min(13, this.degPx * D.step * 0.5), n = Math.min(D.list.length, D.shown);
    for (let i = 0; i < n; i++) {
      const p = D.list[i]; pj(p.lon, p.lat, a); if (a.z < 0.1 || a.x < -20 || a.x > this.w + 20 || a.y < -20 || a.y > this.h + 20) continue;
      const pop = Math.min(1, (D.shown - i) / 60), g = pop < 1 ? 1 + 0.9 * Math.sin(pop * Math.PI) : 1; c.globalAlpha = Math.min(1, pop * 2) * (0.62 + 0.38 * p.k); c.fillStyle = p.color; c.beginPath(); c.arc(a.x, a.y, Math.max(1.2, r * (0.34 + 0.62 * Math.sqrt(p.k)) * g), 0, 7); c.fill();
    } c.globalAlpha = 1;
  }
  /* zone: { box: [south, north, west, east], note } — the waters a storm may start in. */
  _zone(c) {
    const [s, n, w, e] = this.zone.box, pj = projector(this.cam), a = {}, P = []; for (let k = 0; k <= 80; k++) { const side = Math.min(3, Math.floor(k / 20)), t = (k - side * 20) / 20; P.push([[s, w + (e - w) * t], [s + (n - s) * t, e], [n, e - (e - w) * t], [n - (n - s) * t, w]][side]); }
    c.beginPath(); for (const [lat, lon] of P) { pj(lon, lat, a); if (a.z > 0) c.lineTo(a.x, a.y); } c.closePath(); c.setLineDash([7, 6]); c.strokeStyle = '#04101c99'; c.lineWidth = 4; c.stroke(); c.strokeStyle = '#ffffffb8'; c.lineWidth = 1.6; c.stroke(); c.setLineDash([]);
  }
  _lines(c) {
    const pj = projector(this.cam), a = {}, b = {};
    c.lineCap = 'round'; c.lineJoin = 'round';
    for (const t of this.tracks) {
      const n = Math.min(t.pts.length, Math.max(0, Math.floor(t.upto == null ? t.pts.length : t.upto) + 1)); if (n < 2) continue;
      const line = () => { c.beginPath(); let on = false; for (let i = 0; i < n; i += i + 3 < n ? 3 : Math.max(1, n - 1 - i)) { const p = t.pts[i]; pj(p.lon, p.lat, a); if (a.z < 0) { on = false; continue; } on ? c.lineTo(a.x, a.y) : c.moveTo(a.x, a.y); on = true; if (i === n - 1) break; } };
      c.globalAlpha = t.alpha == null ? 1 : t.alpha; c.setLineDash(t.dash || []);
      if (!t.dash) { c.strokeStyle = 'rgba(4,12,20,.55)'; c.lineWidth = (t.width || 2) + 2.5; line(); c.stroke(); }
      c.strokeStyle = t.color; c.lineWidth = t.width || 2;
      if (t.shade) {                                                            // colored along its length, such as by strength
        let col = null, on = false; for (let i = 0; i < n; i += i + 3 < n ? 3 : Math.max(1, n - 1 - i)) {
          const p = t.pts[i], k = t.shade(p.v); pj(p.lon, p.lat, a); if (a.z < 0) { if (on) c.stroke(); on = false; col = null; continue; }
          if (k !== col) { if (on) { c.lineTo(a.x, a.y); c.stroke(); } c.beginPath(); c.moveTo(a.x, a.y); c.strokeStyle = col = k; } else c.lineTo(a.x, a.y);
          on = true; if (i === n - 1) break;
        } if (on) c.stroke();
      } else { line(); c.stroke(); } c.setLineDash([]);
      let bx = -99, by = -99; if (t.ticks) for (let h = 24; h < n; h += 24) { const p = t.pts[h]; pj(p.lon, p.lat, a); if (a.z < 0) continue; const num = t.labels && Math.hypot(a.x - bx, a.y - by) > 17; if (num) { bx = a.x; by = a.y; } c.beginPath(); c.arc(a.x, a.y, num ? 9 : 3, 0, 7); c.fillStyle = num ? '#0a1824' : t.color; c.fill(); if (num) { c.lineWidth = 1.5; c.stroke(); c.fillStyle = '#fff'; c.font = '700 11px Archivo, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(h / 24, a.x, a.y + 0.5); } }
      c.globalAlpha = 1;
    }
    if (!this.tracks.some((t) => t.labels || t.shade)) this._clear(c);
  }

  /* Arrows from a storm to one it is shearing, with how much it adds. The strongest few;
   * each label takes the freest spot beside its arrow. */
  _ties(c) {
    const small = this.w < 900, f = this.frame, S = this._tag || (this._tag = {}), full = [], L = ((this.ties && this.ties()) || []).sort((a, b) => b.kt - a.kt).slice(0, small ? 2 : 3).flatMap((t) => {
      const p = this.px(t.a.lat, t.a.lon), q = this.px(t.b.lat, t.b.lon), dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy); if (p.z < 0 || q.z < 0 || d < 44) return [];
      const mx = (p.x + q.x) / 2 + dy * 0.2, my = (p.y + q.y) / 2 - dx * 0.2, k0 = Math.min(0.2, 30 / d), at = (k) => [(1 - k) ** 2 * p.x + 2 * k * (1 - k) * mx + k * k * q.x, (1 - k) ** 2 * p.y + 2 * k * (1 - k) * my + k * k * q.y];
      return [{ ...t, at, nx: dy / d, ny: -dx / d, pts: Array.from({ length: 21 }, (_, i) => at(k0 + ((1 - 2 * k0) * i) / 20)) }];
    }); if (!L.length) return;
    c.lineCap = c.lineJoin = 'round'; const z = small ? 9 : 11;
    for (const { pts, alpha } of L) {
      const [x, y] = pts[20], [u, v] = pts[18], b = Math.atan2(y - v, x - u); c.globalAlpha = alpha; c.beginPath(); for (const q of pts) c.lineTo(...q);
      c.moveTo(x - z * Math.cos(b - 0.55), y - z * Math.sin(b - 0.55)); c.lineTo(x, y); c.lineTo(x - z * Math.cos(b + 0.55), y - z * Math.sin(b + 0.55));
      c.strokeStyle = '#04101cb0'; c.lineWidth = 6.5; c.stroke(); c.strokeStyle = '#ff9d86'; c.lineWidth = 2.8; c.stroke();
    }
    const h = small ? 11 : 12; for (const m of this.marks) { if (m.at) full.push([m.at.x, m.at.y, 15, 15]); if (m.at && m.box) full.push([m.box.x, m.box.y, m.box.w, 13]); }
    c.font = `680 ${small ? 12.5 : 13}px Archivo, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const t of L) {
      const s = `+${t.kt} kt${small ? '' : ' shear'}`, w = c.measureText(s).width / 2 + 7; let low = 99, spot = null;
      [0.5, 0.3, 0.7, 0.1, 0.9].forEach((k, i) => [0, 1, -1, 1.7, -1.7].forEach((e, j) => {
        const [ax, ay] = t.at(k), out = Math.abs(t.nx) * w + Math.abs(t.ny) * h + 5, x = ax + t.nx * out * e, y = ay + t.ny * out * e, id = `${i}${j}`;
        const hit = full.reduce((n, q) => n + (Math.abs(q[0] - x) < q[2] + w && Math.abs(q[1] - y) < q[3] + h ? 3 : 0), 0) + L.reduce((n, o) => n + o.pts.filter((q, g) => Math.abs(q[0] - x) < w + 3 && Math.abs(q[1] - y) < h + 3 && (o !== t || g > 14 || g < 3 || j)).length * 0.5, 0);
        const cost = hit + (x - w < f.x + 4 || x + w > f.x + f.w - 4 || y - h < f.y + 4 || y + h > f.y + f.h - 4 ? 20 : 0) + (e ? 0.3 * Math.abs(e) : t.pts.length && Math.hypot(t.pts[20][0] - t.pts[0][0], t.pts[20][1] - t.pts[0][1]) < 2 * w + 40 ? 4 : 0) + i * 0.15 - (S[t.id] === id ? 0.8 : 0);
        if (cost < low) { low = cost; spot = { x, y, id }; }
      })); if (!spot) continue; S[t.id] = spot.id; full.push([spot.x, spot.y, w, h]);
      c.globalAlpha = t.alpha; c.fillStyle = '#0a1824eb'; c.beginPath(); c.roundRect(spot.x - w, spot.y - h, 2 * w, 2 * h, 8); c.fill(); c.fillStyle = '#ffd9cf'; c.fillText(s, spot.x, spot.y + 0.5);
    } c.globalAlpha = 1;
  }

  /* Track lines stop short of the storms, so they never cross out an eye. */
  _clear(c) {
    for (const s of this.storms) {
      if (s.life != null && s.life < 0.05) continue; const p = this.px(s.lat, s.lon); if (p.z < 0) continue;
      const boost = this.sizeBoost != null ? this.sizeBoost : Math.max(1, Math.min(1.6, 11 / this.degPx)), r = Math.max(9, Math.min(110, 1.7 * boost * (s.size || 1) * this.degPx)), g = c.createRadialGradient(p.x, p.y, r * 0.35, p.x, p.y, r);
      g.addColorStop(0, '#000'); g.addColorStop(1, 'transparent'); c.globalCompositeOperation = 'destination-out'; c.globalAlpha = 1; c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, r, 0, 7); c.fill(); c.globalCompositeOperation = 'source-over';
    }
  }

  /* Wind streaks ride the same steering field that moves the storms. Their length is a
   * slice of time, so every screen shows the same picture whatever its frame rate, and
   * slow tropical air is sped up until it reads: longer still means faster. A dark edge
   * keeps them visible over bright cloud. They slide in beneath the tracks already drawn. */
  _streaks(dt) {
    const c = this.ctx, f = this.frame, small = this.w < 900, still = reducedMotion(), day = this.env.start + this.view.day, px = this.degPx, pj = projector(this.cam), a = {};
    const TAIL = 0.95, LIFE = 2.9, GAP = 0.05, lw = small ? 2.1 : 1.9, pace = small ? 21 : 29, inside = (x, y, m) => x > f.x - m && x < f.x + f.w + m && y > f.y - m && y < f.y + f.h + m;
    // One step along the wind, in degrees; null off the edge of the data.
    const move = (p, sec) => {
      const W = p.lat < 0.5 || p.lat > 59 ? null : steerAt(this.env, day, p.lat, p.lon); if (!W) return false;
      const k = (pace * Math.pow(Math.hypot(W[0], W[1]) + 0.01, -0.4) * sec) / px; p.lat += W[1] * k; p.lon = wrap(p.lon + (W[0] * k) / Math.max(0.3, Math.cos(p.lat * RAD))); return true;
    };
    const born = (x, y, age) => { const q = unproject(this.cam, x, y); return q && q.lat > 0.5 && q.lat < 59 ? { lat: q.lat, lon: q.lon, age, lag: 0, tail: [q.lon, q.lat] } : null; };
    if (still) {                                                                  // no motion wanted: a field of still arrows instead
      const key = [this.cam.lon, this.cam.lat, this.cam.R, f.w, f.h, day].map((v) => v.toFixed(2)).join();
      if (key !== this._field) {
        this._field = key; this.parts = []; const g = small ? 46 : 60;
        for (let y = f.y + g / 2, r = 0; y < f.y + f.h; y += g, r++) for (let x = f.x + (r % 2 ? g : g / 2); x < f.x + f.w; x += g) { const p = born(x, y, LIFE / 2); if (!p) continue; for (let k = 0; k < 12 && move(p, TAIL / 18); k++) p.tail.push(p.lon, p.lat); if (p.tail.length > 8) this.parts.push(p); }
      }
    } else {
      const N = Math.round(Math.min(420, (f.w * f.h) / (small ? 1450 : 1900))), fresh = (age) => { for (let k = 0; k < 6; k++) { const p = born(f.x + Math.random() * f.w, f.y + Math.random() * f.h, age); if (p) return p; } return null; }, sec = Math.min(110, dt) / 1000;
      this._field = null; if (this.parts.length > N) this.parts.length = N; while (this.parts.length < N) { const p = fresh(Math.random() * LIFE * 0.7); if (!p) break; this.parts.push(p); }
      this.parts.forEach((p, i) => {
        p.age += sec; p.lag += sec; pj(p.lon, p.lat, a);
        if (p.age > LIFE || a.z < 0.05 || !inside(a.x, a.y, 40) || !move(p, sec)) { this.parts[i] = fresh(0) || p; return; }
        if (p.lag >= GAP) { p.lag = 0; p.tail.push(p.lon, p.lat); if (p.tail.length > (2 * TAIL) / GAP) p.tail.splice(0, 2); }
      });
    }
    // Sort the pieces by brightness first, so a few hundred streaks take a few dozen strokes.
    const F = 4, Q = 9, bright = Array.from({ length: F * Q }, () => new Path2D()), edge = Array.from({ length: F }, () => new Path2D()), eyes = this.storms.filter((s) => s.life == null || s.life > 0.3);
    for (const p of this.parts) {
      let near = 1; for (const s of eyes) near = Math.min(near, (Math.hypot(p.lat - s.lat, wrap(p.lon - s.lon)) - 0.5) / 1.1);                     // leave the eyes clear
      const fade = Math.round(F * Math.max(0, Math.min(1, near, still ? 1 : p.age / 0.4, still ? 1 : (LIFE - p.age) / 0.6))) - 1; if (fade < 0) continue;
      const P = []; for (let k = 0; k < p.tail.length; k += 2) { pj(p.tail[k], p.tail[k + 1], a); if (a.z > 0.05) P.push(a.x, a.y); } if (!still) { pj(p.lon, p.lat, a); P.push(a.x, a.y); }
      const n = P.length / 2; if (n < 3) continue; const at = (t) => Math.min(n - 1, Math.round(t * (n - 1)));
      for (let q = 0; q < Q; q++) { const from = at(q / Q), to = at((q + 1) / Q), L = bright[fade * Q + q]; if (to <= from) continue; L.moveTo(P[2 * from], P[2 * from + 1]); for (let k = from + 1; k <= to; k++) L.lineTo(P[2 * k], P[2 * k + 1]); }
      const E = edge[fade], m = at(0.3); E.moveTo(P[2 * m], P[2 * m + 1]); for (let k = m + 1; k < n; k++) E.lineTo(P[2 * k], P[2 * k + 1]);
      if (still) { const x = P[2 * n - 2], y = P[2 * n - 1], b = Math.atan2(y - P[2 * n - 5], x - P[2 * n - 6]); for (const L of [bright[fade * Q + Q - 1], E]) { L.moveTo(x - 6 * Math.cos(b - 0.55), y - 6 * Math.sin(b - 0.55)); L.lineTo(x, y); L.lineTo(x - 6 * Math.cos(b + 0.55), y - 6 * Math.sin(b + 0.55)); } }
    }
    c.save(); c.globalCompositeOperation = 'destination-over'; c.lineJoin = 'round'; c.strokeStyle = '#fff';
    for (let i = F * Q - 1; i >= 0; i--) { const q = ((i % Q) + 1) / Q; c.lineCap = q === 1 ? 'round' : 'butt'; c.globalAlpha = 0.96 * ((Math.floor(i / Q) + 1) / F) * Math.pow(q, 1.2); c.lineWidth = lw * (0.4 + 0.6 * q); c.stroke(bright[i]); }
    c.lineCap = 'round'; c.strokeStyle = '#04101c'; c.lineWidth = lw + 2.2; edge.forEach((E, i) => { c.globalAlpha = (0.4 * (i + 1)) / F; c.stroke(E); });
    c.restore();
  }

  /* Panels hold live close-ups, so nothing may be inked across them. */
  _hole(c) {
    if (!this.windows.length) return;
    const r = (this.panel || (this.panel = document.getElementById('panel'))).getBoundingClientRect();
    c.clearRect(r.left, r.top, r.width, r.height); c.beginPath(); c.rect(0, 0, this.w, this.h); c.rect(r.left, r.top, r.width, r.height); c.clip('evenodd');
  }

  /* far: stand further off than the rest. loud: a label that is never hidden.
   * marks: [{ el, lat, lon, dx, dy, far, loud }] — DOM pinned to the globe. */
  _place() {
    const f = this.frame, badge = this.w < 900 ? 24 : 28;
    // Badges stand clear of the cloud they name: further out as the storm fills more of the screen.
    const base = (this.far || 1) * Math.max(badge * 0.72, Math.min(this.w < 900 ? 34 : 62, this.degPx * 2.1)); this.marksEl.style.setProperty('--d', `${base.toFixed(1)}px`);
    for (const [mi, m] of this.marks.entries()) {
      const off = base * (m.far || 1); if (m.far !== m.was) { m.was = m.far; m.el.style.setProperty('--d', `calc(${m.far} * ${base.toFixed(1)}px)`); if (!m.far) m.el.style.removeProperty('--d'); }
      const p = m.xy ? m.xy() || { x: -999, y: -999, z: 0 } : this.px(m.lat, m.lon, m.up), out = p.z < 0.12 || p.x < f.x - 4 || p.x > f.x + f.w + 4 || p.y < f.y - 4 || p.y > f.y + f.h + 4 || (!!m.name && !m.tag && this.cam.tilt > 0.35) || (this.w < 900 && !!m.name && !m.tag && (p.y - off < f.y - 12 || p.x - off < 9));
      m.el.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
      m.el.classList.toggle('off', out && !m.always);
      if (!m.name) continue; if (out || m.el.classList.contains('gone')) { m.at = m.box = null; continue; }   // nothing to dodge
      // Names sit right of the badge, or move left, below or above to avoid the edge or a neighbour.
      if (!m.w) m.w = m.name.offsetWidth + 6;
      const gap = m.tag ? 0 : off, h = m.tag ? 5 : badge / 2, x = p.x - gap, y = p.y - gap, w = m.w / 2; m.at = { x, y };
      const sides = [['', x + h + w, y], ['flip', x - h - w, y], ['below', x, y + h + 10], ['above', x, y - h - 10]];
      const covers = ([, cx, cy]) => this.marks.filter((q) => q !== m && q.at && Math.abs(q.at.y - cy) < h + 9 && Math.abs(q.at.x - cx) < h + w).length;
      const cost = (q, k) => { const [side, cx, cy] = q; return (cx - w < f.x + 2 || cx + w > f.x + f.w - 2 || cy < f.y + 8 || cy > f.y + f.h - 8 ? 9 : 0) + (k > 1 ? 0.6 : 0) - (side === m.side ? (m.tag ? 0.3 : 0.5) : 0)
        + covers(q) * 2
        + this.marks.filter((q, k) => q !== m && q.box && !q.mute && (!m.tag || k < mi) && Math.abs(q.box.y - cy) < (m.tag ? 23 : 18) && Math.abs(q.box.x - cx) < q.box.w + w).length; };
      let best = sides[0], low = 99; sides.forEach((q, k) => { const c = cost(q, k); if (c < low) { low = c; best = q; } });
      m.box = { x: best[1], y: best[2], w }; const mute = m.loud ? false : m.tag ? low > 0.65 : covers(best) > 0; if (m.mute !== mute && (mute || m.mute !== undefined)) { m.mute = mute; m.name.style.visibility = m.mute ? 'hidden' : ''; }   // a crowded map keeps the strongest names, and no name lies under another storm's badge
      if (m.side !== best[0]) { for (const k of ['flip', 'below', 'above']) m.el.classList.toggle(k, k === best[0]); m.side = best[0]; }
    }
  }
  setMarks(list) { this.marksEl.replaceChildren(...list.map((m) => m.el)); this.marks = list; this._place(); }
}

/* Visual state of a simulated storm at a (fractional) hour. */
export function stormAt(s, hr) {
  const T = s.track, last = T.length - 1, h = Math.max(0, Math.min(last, hr)), i = Math.floor(h), w = h - i, a = T[i], b = T[Math.min(last, i + 1)];
  if (!s._pk) {
    let m = 0, eye = 0, last = -1; s._pk = T.map((p) => (m = Math.max(m, p.v)));
    // A finished eyewall replacement leaves a wide eye that tightens over a few days.
    // Which way the cloud shield leans: the shear, smoothed over about a day so it swings rather than flips.
    // Cloud answers slowly: shear and decay take about half a day to reshape it, and recovery a day.
    let sh = T[0].shear, dc = 0; s._felt = T.map((p) => (sh += (p.shear - sh) * 0.13));
    s._fade = T.map((p, q) => { const x = Math.max(p.lf * 0.9, smooth(0.35, 0.85, (s._pk[q] - p.v) / s._pk[q]) * 0.75); return (dc += (x - dc) * (x > dc ? 0.13 : 0.06)); });
    let x = 0, y = 0; const V = T.map((p) => { const k = 0.05; x += (Math.cos(p.dir) * p.shear + 2 - x) * k; y += (Math.sin(p.dir) * p.shear + 1.5 - y) * k; return [x, y]; }); x = V[V.length - 1][0]; y = V[V.length - 1][1];
    s._lean = V.map(() => 0); for (let q = V.length - 1; q >= 0; q--) { x += (V[q][0] - x) * 0.05; y += (V[q][1] - y) * 0.05; s._lean[q] = Math.atan2(y, x); }
    s._eye = T.map((p) => { if (p.erc >= 0) { last = p.erc; return 1 + eye; } if (last > 0.9) eye = 0.65; last = -1; eye *= 0.975; return 1 + eye; });
  }
  const v = lerp(a.v, b.v, w), pk = s._pk[i], lf = lerp(a.lf, b.lf, w), swing = (p, q) => Math.atan2(Math.sin(q - p), Math.cos(q - p)), turn = swing(a.dir, b.dir), l0 = s._lean[i], l1 = s._lean[Math.min(last, i + 1)];
  const lat = lerp(a.lat, b.lat, w), girth = (s.size || 1) * Math.max(0.85, Math.min(1.3, 0.82 + 0.0012 * h + 0.011 * (lat - 12)));
  const spent = s.end === 'merged' || s.end === 'dissipated' || s.end === 'left-basin' || s.end === 'left-map';
  return {
    lat, size: girth, ring: a.erc >= 0 ? (b.erc >= 0 ? lerp(a.erc, b.erc, w) : a.erc) : -1, eye: s._eye[i], lon: a.lon + wrap(b.lon - a.lon) * w, v, peak: pk, shear: lerp(a.shear, b.shear, w), mpi: lerp(a.mpi, b.mpi, w), m: lerp(a.m, b.m, w), lf,
    felt: lerp(s._felt[i], s._felt[Math.min(last, i + 1)], w), decay: lerp(s._fade[i], s._fade[Math.min(last, i + 1)], w), dir: a.dir + turn * w, lean: l0 + swing(l0, l1) * w, seed: s.look, cast: s.cast, done: spent && hr >= last,
    life: spent ? 1 - smooth(0, 14, hr - last) : 1,
  };
}
