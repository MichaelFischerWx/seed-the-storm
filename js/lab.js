/* lab.js — the Storm Lab: one storm, a few sliders, the same intensity
 * equations the game uses. Doubles as the tutorial: six experiments, any order. */
import { step, startMoisture, steadyState, wake, MS_KT, kt5 } from './sim/model.js';
import { strength } from './sim/story.js';
import { smooth } from './gfx/look.js';
import { unlock } from './notes.js';
import { Slice } from './gfx/slice.js';
import { SUN, LOW_SUN, SUNWARD } from './stage.js';
import { $, $$, el, icon, catColor, store, track, cue } from './ui/kit.js';

/* Empirical potential intensity from sea temperature (DeMaria & Kaplan 1994),
 * tapered to nothing over cool water. Scaled so that a storm with everything
 * going for it settles near that observed maximum. */
const mpiFromSst = (c) => 0.83 * (28.2 + 55.8 * Math.exp(0.1813 * (Math.min(c, 30.3) - 30))) * Math.max(0, Math.min(1, (c - 23) / 4)) * MS_KT;
const HALF = innerWidth < 900 ? 5 : 6.4;                                      // degrees from the storm to the edge of the view
const HPS = 5;                                      // storm hours per second

const TASKS = [
  { id: 'grow', t: 'Grow a hurricane', h: 'Warm the water, calm the shear', ok: (s) => s.v >= 64, say: 'That is a hurricane: 64 kt. Warm water supplied the heat, and low shear let the storm stand upright.', note: 'fuel' },
  { id: 'five', t: 'Reach Category 5', h: 'Watch the white limit marker', ok: (s) => s.v >= 137, say: 'Category 5. Notice how hard that was: nearly everything had to be perfect.', note: 'cat5' },
  { id: 'tear', t: 'Tear it apart with shear', h: 'Start from Category 3 or higher', ok: (s) => s.was >= 96 && s.v < 64 && s.shear >= 24 && s.pos < 0.3, say: 'Same warm water, very different storm. See how the cold cloud slid off to one side of the center?', note: 'shear' },
  { id: 'dry', t: 'Choke it with dry air', h: 'Category 3 or higher, light shear, low humidity', ok: (s) => s.was >= 96 && s.v < 80 && s.rh <= 35 && s.shear <= 16 && s.pos < 0.3, say: 'Shear this light would not have done it alone. It let the dry air in, and the dry air killed the thunderstorms.', note: 'dry' },
  { id: 'stall', t: 'Let it stall', h: 'Slow a Category 3 to a crawl', ok: (s) => s.was >= 96 && s.fwd <= 5 && s.v < s.was - 22 && s.shear <= 16 && s.rh >= 55 && s.sst >= 27 && s.pos < 0.3, say: 'It stirred cold water up from below and sat in it. Storms that keep moving find fresh, warm water.', note: 'wake' },
  { id: 'land', t: 'Make landfall', h: 'Move a hurricane inland', ok: (s) => s.landAt >= 64 && s.v < s.landAt * 0.55, say: 'Cut off from the sea, it lost nearly half its wind. Real storms still bring dangerous flooding at this stage.', note: 'land' },
];

export class Lab {
  constructor(app) { this.app = app; this.stage = app.stage; }
  start() {
    const { app, stage } = this, done = new Set(store.get().lab || []); track('lab_open');
    const S = this.S = { v: 32, sst: 27, shear: 12, rh: 60, fwd: 11, pos: 0, m: 0.45, posNow: 0, was: 0, landAt: 0 };
    app.screen('lab'); stage.globe.land('gulf');
    $('#bar').innerHTML = `<button class="icon-btn" id="quit" aria-label="Back to menu">${icon('back')}</button><div class="where"><b>Storm Lab</b></div>`;
    $('#quit').onclick = () => app.home();
    $('#tools').innerHTML = `<div class="seg" role="radiogroup" aria-label="View"><button role="radio" data-l="sat">Satellite</button><button role="radio" data-l="ir">Infrared</button><button role="radio" data-l="cut">Inside</button></div><button class="tog" id="side" aria-pressed="false" aria-label="From the side">${icon('side')}<span>From the side</span></button><button class="tog" id="parts" aria-pressed="false" aria-label="Name the parts">${icon('tag')}<span>Name the parts</span></button>`;
    const sl = (id, n, a, b, st, v, l, r) => `<label class="sl"><span><b>${n}</b><output id="o-${id}"></output></span><input id="s-${id}" type="range" min="${a}" max="${b}" step="${st}" value="${v}"><span class="ends"><em>${l}</em><em>${r}</em></span></label>`;
    $('#panel').innerHTML = `<div class="scroll"><div class="dial"><div class="kt"><b>32</b><small>kt</small></div><div class="ct"></div><div class="gauge wide"><i></i><u></u></div><p class="now" aria-live="off"></p></div>
      <div class="sls">${sl('sst', 'Water', 23, 31, 0.1, S.sst, 'cool', 'very warm')}${sl('shear', 'Wind shear', 0, 50, 1, S.shear, 'calm', 'hostile')}${sl('rh', 'Humidity', 15, 90, 1, S.rh, 'dry', 'moist')}${sl('fwd', 'Forward speed', 1, 25, 1, S.fwd, 'stalled', 'racing')}${sl('pos', 'Position', 0, 1, 0.01, 0, 'open Gulf', 'far inland')}</div>
      <h3>Six experiments</h3><ol class="tasks">${TASKS.map((t) => `<li data-t="${t.id}" class="${done.has(t.id) ? 'ok' : ''}"><span class="dot">${icon('check')}</span><span><b>${t.t}</b><small>${t.h}</small></span></li>`).join('')}</ol></div>
      <div class="go"><button class="btn rs">New storm</button><button class="btn primary pl">Play the game</button></div>`;
    $('.rs').onclick = () => { S.v = 32; S.m = 0.45; S.was = 0; S.landAt = 0; S.pos = 0; S.posNow = 0; $('#s-pos').value = 0; read(); };
    $('.pl').onclick = () => app.play('daily');
    const read = () => { S.sst = +$('#s-sst').value; S.shear = +$('#s-shear').value; S.rh = +$('#s-rh').value; S.fwd = +$('#s-fwd').value; S.pos = +$('#s-pos').value; $('#o-rh').textContent = `${S.rh}%`; $('#o-fwd').textContent = `${S.fwd} kt`; $('#o-sst').textContent = `${S.sst.toFixed(1)} °C`; $('#o-shear').textContent = `${S.shear} kt`; $('#o-pos').textContent = S.pos < 0.45 ? 'Over water' : S.pos < 0.6 ? 'At the coast' : 'Over land'; };
    $$('.sl input').forEach((i) => { i.oninput = read; }); read();
    stage.tracks = []; stage.windows = []; stage.setMarks([]); stage.wind = false; stage.drift = 0; stage.interactive = false; stage.setMode('sat'); stage.goal.night = 0; stage.goal.clouds = 0.6; stage.sizeBoost = 1;
    let cut = false; const seg = () => { $$('#tools [data-l]').forEach((b) => b.setAttribute('aria-checked', b.dataset.l === (cut ? 'cut' : stage.mode))); $('#side').style.display = cut ? 'none' : ''; }; seg();
    $('#tools .seg').onclick = (e) => { const b = e.target.closest('[data-l]'); if (!b) return; const was = cut; cut = b.dataset.l === 'cut'; if (!cut) stage.setMode(b.dataset.l); seg(); if (cut !== was) open(cut); };
    // name, degrees east and north of the center, weakest storm that shows it, label side, most shear it survives
    const PARTS = [['Eye', 0, 0, 98, '', 24], ['Eyewall', -0.34, 0.34, 88, 'lt', 27], ['Dense overcast', 0.8, 1.05, 45, ''], ['Rainband', 1.5, -1.75, 34, ''], ['Outflow cloud', -1.35, -1.6, 50, 'lt']];
    let parts = null, side = false;
    const look = (ms) => { const s = stage.storms[0], tall = stage.h > stage.w; stage.orbit = side; stage.sunGoal = side ? LOW_SUN : SUN; stage.fly({ lon: s.lon, lat: s.lat, ...(side ? { half: parts ? 2.6 : 3.6, tilt: 1.02, head: SUNWARD, turn: parts ? 0 : 0.05, fy: tall ? 0.05 : 0.08 } : { half: parts ? 4.3 : HALF }) }, ms); };
    $('#side').onclick = (e) => { side = !side; e.currentTarget.setAttribute('aria-pressed', side); look(1500); clearTimeout(this.tip); if (side) cue('Drag to fly around it', ''); this.tip = setTimeout(() => { if (document.body.dataset.screen === 'lab') $('.cue')?.classList.remove('on'); }, side ? 3600 : 0); };
    // Cut the storm open. The labels are on from the start here: this view is for reading.
    const INSIDE = innerWidth < 900 ? [['in', 'Air flows in', ''], ['wall', 'Eyewall', ''], ['tow', 'Tall thunderstorms', ''], ['eye', 'Eye', 'lt'], ['out', 'Air flows out', 'lt'], ['dry', 'Dry air', ''], ['warm', 'Warm water', ''], ['cold', 'Cold water', '']]
      : [['in', 'Air flows in', ''], ['to', 'Wind toward you', 'lt ring here'], ['from', 'Wind away from you', 'ring'], ['wall', 'Eyewall: air shoots up', ''], ['tow', 'Tall thunderstorms: air rises', ''], ['eye', 'Eye: air sinks and warms', 'lt'], ['out', 'Air flows out on top', 'lt'], ['band', 'Rainband', ''], ['dry', 'Dry air', ''], ['warm', 'Warm water: the fuel', ''], ['cold', 'Cold water stirred up', '']];
    let inner = null, named = true;
    const tags = () => { inner = cut && named ? INSIDE.map(([id, t, at]) => ({ id, at, up: 0, lat: 0, lon: 0, always: true, xy: () => stage.scene && stage.scene.part(id), el: el(`<span class="part cut ${at}"><i></i><b>${t}</b></span>`) })) : null; stage.setMarks(inner || parts || []); };
    const open = (on) => { if (on) { stage.scene = stage.scene || new Slice(stage); stage.scene.goal = 1; clearTimeout(this.tip); if (innerWidth < 900) { hold = 5000; now.textContent = 'You are looking at a slice through the middle. Height is stretched about ten times.'; now.classList.add('say'); } else cue('Height is stretched about ten times', ''); this.tip = setTimeout(() => { if (document.body.dataset.screen === 'lab') $('.cue')?.classList.remove('on'); }, 3600); } else if (stage.scene) stage.scene.goal = 0; $('#parts').setAttribute('aria-pressed', on ? named : !!parts); stage.orbit = side && !on; tags(); };
    $('#parts').onclick = (e) => { if (cut) { named = !named; e.currentTarget.setAttribute('aria-pressed', named); return tags(); } const on = !parts; e.currentTarget.setAttribute('aria-pressed', on); parts = on ? PARTS.map(([t, x, y, min, side, most = 99]) => ({ t, most, side, gx: x, gy: y, hx: x, hy: y, el: el(`<span class="part ${side}"><i></i><b>${t}</b></span>`), x, y, min, up: t === 'Rainband' ? 0.55 : 0.9, lat: 0, lon: 0 })) : null; stage.setMarks(parts || []); look(700); };
    // Bands turn with the storm, so their labels look for a real one: just after a frame is drawn, find
    // the brightest streak near where the label sits, and move there if it is clearly better.
    const pr = document.createElement('canvas'), pc = pr.getContext('2d', { willReadFrequently: true }), N = 64; pr.width = pr.height = N; let since = 0;
    stage.after = (dt) => {
      since += dt; if (!parts || cut || since < 650 || stage.trip || stage.view.ir > 0.05) return; since = 0;
      const st = stage.storms[0], k = 1 / Math.cos((st.lat * Math.PI) / 180), at = (x, y, up) => stage.px(st.lat + y, st.lon + x * k, up), sky = $('#sky'), z = sky.width / stage.w;
      const c = at(0, 0, 0.6), e = at(2.9, 0, 0.6), half = Math.hypot(e.x - c.x, e.y - c.y); if (!(half > 20)) return;
      pc.fillRect(0, 0, N, N); pc.drawImage(sky, (c.x - half) * z, (c.y - half) * z, 2 * half * z, 2 * half * z, 0, 0, N, N); const d = pc.getImageData(0, 0, N, N).data;
      const lum = (x, y, up) => { const p = at(x, y, up), i = Math.round(((p.x - c.x) / half + 1) * N / 2), j = Math.round(((p.y - c.y) / half + 1) * N / 2); if (i < 0 || j < 0 || i >= N || j >= N) return 0; const o = (j * N + i) * 4; return (d[o] + d[o + 1] + d[o + 2]) / 765; };
      for (const q of parts) {
        if (q.t !== 'Rainband' && q.t !== 'Outflow cloud') continue; const band = q.t === 'Rainband', home = Math.atan2(q.hy, q.hx);
        const score = (r, a) => { const f = (s) => lum(s * Math.cos(a), s * Math.sin(a), q.up), m = f(r); return (band ? m + 0.7 * (2 * m - f(r - 0.42) - f(r + 0.42)) : -Math.abs(m - 0.5)) - 0.12 * Math.hypot(r * Math.cos(a) - q.gx, r * Math.sin(a) - q.gy); };
        let best = score(Math.hypot(q.gx, q.gy), Math.atan2(q.gy, q.gx)) + 0.07, to = null; for (let r = 1.5; r <= 2.45; r += 0.16) for (let j = -4; j <= 4; j++) { const v = score(r, home + j * 0.14); if (v > best) { best = v; to = [r * Math.cos(home + j * 0.14), r * Math.sin(home + j * 0.14)]; } }
        if (to) [q.gx, q.gy] = to;
      }
    };
    const p0 = this.storm(S); stage.storms = [p0]; app.settle(); look(1500); stage.globe.lean(true);
    const D = $('.dial'), kt = $('.kt b', D), ct = $('.ct', D), bar = $('.gauge i', D), mk = $('.gauge u', D), now = $('.now', D); let hold = 0;
    stage.onTick = (dt) => {
      dt = Math.min(110, dt); const hrs = (dt / 1000) * HPS, mpi = mpiFromSst(S.sst); S.posNow += (S.pos - S.posNow) * (1 - Math.exp(-dt / 500));
      const st = this.storm(S), lf = st.lf, e = { mpi, shear: S.shear, rh: S.rh, hm: 35, gm: 6.5, ut: S.fwd / MS_KT, lf }, q = step(S, e, e, hrs); S.v = Math.max(18, q.v); S.m = Math.max(S.v < 40 ? Math.min(0.3, startMoisture(S.v, e, 0)) : 0, q.m); S.was = Math.max(S.was, S.v); if (S.v < 40) S.was = S.v;
      if (lf > 0.5) { if (!S.landAt) S.landAt = S.v; } else if (lf < 0.2) S.landAt = 0;
      const old = stage.storms[0]; stage.storms = [{ ...st, v: S.v, clock: old ? old.clock : 5 }];
      if (!stage.trip) { stage.cam.lat += (st.lat - stage.cam.lat) * (1 - Math.exp(-dt / 400)); stage.cam.lon = st.lon; }
      if (stage.scene) { stage.scene.set({ v: S.v, shear: S.shear, rh: S.rh, sst: S.sst, land: lf, cool: Math.max(0, Math.min(1, (1 - wake(S.v, e)) * 1.25)) }, dt); if (inner) inner.forEach((q) => { const p = stage.scene.part(q.id), f = stage.frame; q.el.classList.toggle('gone', !p); if (!p) return; const n = (q.w = q.w || $('b', q.el).offsetWidth) + 22; q.el.classList.toggle('lt', q.at.startsWith('lt') ? p.x - n > f.x : p.x + n > f.x + f.w); }); }
      if (parts) parts.forEach((q) => { const k = 1 - Math.exp(-dt / 260); if (q.t === 'Eyewall') { q.gx = side ? -0.1 : q.hx; q.gy = side ? -0.55 : q.hy; }   // beside the eye on screen, from either view
        q.x += (q.gx - q.x) * k; q.y += (q.gy - q.y) * k; q.lat = st.lat + q.y; q.lon = st.lon + q.x / Math.cos((st.lat * Math.PI) / 180); q.el.classList.toggle('gone', S.v < q.min || S.shear > q.most || st.decay > 0.5); });
      if (parts) {                                          // each name on its better side; where two would collide, the less important one steps back
        const f = stage.frame, taken = []; for (const t of ['Eye', 'Eyewall', 'Rainband', 'Dense overcast', 'Outflow cloud']) {
          const q = parts.find((z) => z.t === t); if (!q || q.el.classList.contains('gone')) continue; const p = stage.px(q.lat, q.lon, q.up), n = (q.w = q.w || $('b', q.el).offsetWidth) + 14, was = q.now || q.side;
          const box = (s) => (s === 'lt' ? [p.x - n, p.x] : [p.x, p.x + n]), bad = (s) => { const [a, b] = box(s); return (a < f.x + 4 || b > f.x + f.w - 4 ? 2 : 0) + taken.filter((z) => a < z[1] && b > z[0] && Math.abs(z[2] - p.y) < 23).length * 2 + (s === was ? 0 : 1); };
          const s = bad('lt') < bad('') ? 'lt' : '', hide = bad(s) > 1; q.now = s; q.el.classList.toggle('lt', s === 'lt'); q.el.classList.toggle('hid', hide); if (!hide) taken.push([...box(s), p.y]);
        }
      }
      const goal = lf > 0.5 ? 15 : steadyState(e), v = kt5(S.v);
      if (this._v !== v) { this._v = v; kt.textContent = v; ct.textContent = strength(S.v); bar.style.background = catColor(S.v); }
      bar.style.width = `${(Math.min(165, S.v) / 165) * 100}%`; mk.style.left = `${(Math.min(165, goal) / 165) * 100}%`; mk.hidden = goal < 20;
      hold -= dt; if (hold < 3200 && Math.abs(S.v - D.at) > 14) hold = 0; if (hold <= 0) { hold = 350; now.classList.remove('say'); const g = kt5(goal); now.textContent = lf > 0.5 ? 'Over land. No evaporation, so there is nothing to feed the winds.' : lf > 0.1 ? 'Coming ashore. The part over land has lost its fuel.' : S.sst < 25.5 ? 'The water is too cool to keep the thunderstorms going.' : goal < 34 ? (S.rh < 45 && S.shear < 30 ? 'Dry air is reaching the core and putting out the thunderstorms.' : 'Shear this strong tears the storm down faster than the ocean can build it.') : S.v >= 64 && wake(S.v, e) < 0.55 ? `Too slow. It is stirring up cold water and can hold only about ${g} kt.` : S.v < goal * 0.93 ? `Growing. These conditions can support about ${g} kt.` : S.v > goal * 1.08 ? `Weakening toward the ${g} kt these conditions can support.` : `Holding near its limit of ${g} kt.`; }
      for (const t of TASKS) if (!done.has(t.id) && t.ok({ ...S, pos: S.posNow })) { done.add(t.id); store.set({ lab: [...done] }); $(`[data-t="${t.id}"]`).classList.add('ok'); now.textContent = t.say; now.classList.add('say'); D.at = S.v; $('#live').textContent = t.say; hold = 5000; track('lab_task', { id: t.id }); unlock([t.note]); }
    };
  }
  storm(S) { const lat = 25.2 + S.posNow * 8.6, lon = -89.2 + S.posNow * 1.2, lf = smooth(29.4, 31.2, lat); return { lat, lon, v: S.v, m: S.m, shear: S.shear, dir: 0.15, seed: 0.62, lf, decay: Math.max(lf * 0.85 * (S.v < 70 ? 1 : 0.6), 0.8 * smooth(25.8, 24.2, S.sst)), life: 1 }; }
}
