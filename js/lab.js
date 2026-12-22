/* lab.js — the Storm Lab: one storm, three sliders, the same intensity model
 * the game uses. Doubles as the tutorial: four experiments, in any order. */
import { intensityTendency, steadyState, MS_KT, kt5 } from './sim/model.js';
import { strength } from './sim/story.js';
import { smooth } from './gfx/look.js';
import { unlock } from './notes.js';
import { $, $$, el, icon, catColor, store, track } from './ui/kit.js';

/* Empirical potential intensity from sea temperature (DeMaria & Kaplan 1994),
 * tapered to nothing over cool water. */
const mpiFromSst = (c) => (28.2 + 55.8 * Math.exp(0.1813 * (c - 30))) * Math.max(0, Math.min(1, (c - 23) / 4)) * MS_KT;
const HALF = 5;                                      // degrees from the storm to the edge of the view
const HPS = 5;                                      // storm hours per second

const TASKS = [
  { id: 'grow', t: 'Grow a hurricane', h: 'Warm the water, calm the shear', ok: (s) => s.v >= 64, say: 'That is a hurricane: 64 kt. Warm water supplied the heat, and low shear let the storm stand upright.', note: 'fuel' },
  { id: 'five', t: 'Reach Category 5', h: 'Look for the ceiling marker', ok: (s) => s.v >= 137, say: 'Category 5. Notice how hard that was: nearly everything had to be perfect.', note: 'cat5' },
  { id: 'tear', t: 'Tear it apart with shear', h: 'Start from Category 3 or higher', ok: (s) => s.was >= 96 && s.v < 64 && s.shear >= 24 && s.pos < 0.3, say: 'Same warm water, very different storm. See how the cold cloud slid off to one side of the center?', note: 'shear' },
  { id: 'land', t: 'Make landfall', h: 'Move a hurricane inland', ok: (s) => s.landAt >= 64 && s.v < s.landAt * 0.55, say: 'Cut off from the sea, it lost nearly half its wind. Real storms still bring dangerous flooding at this stage.', note: 'land' },
];

export class Lab {
  constructor(app) { this.app = app; this.stage = app.stage; }
  start() {
    const { app, stage } = this, done = new Set(store.get().lab || []); track('lab_open');
    const S = this.S = { v: 32, sst: 27, shear: 14, pos: 0, posNow: 0, was: 0, landAt: 0 };
    app.screen('lab');
    $('#bar').innerHTML = `<button class="icon-btn" id="quit" aria-label="Back to menu">${icon('back')}</button><div class="where"><b>Storm Lab</b></div>`;
    $('#quit').onclick = () => app.home();
    $('#tools').innerHTML = `<div class="seg" role="radiogroup" aria-label="View"><button role="radio" data-l="sat">Satellite</button><button role="radio" data-l="ir">Infrared</button></div><button class="tog" id="parts" aria-pressed="false"><span>Name the parts</span></button>`;
    const sl = (id, n, a, b, st, v, l, r) => `<label class="sl"><span><b>${n}</b><output id="o-${id}"></output></span><input id="s-${id}" type="range" min="${a}" max="${b}" step="${st}" value="${v}"><span class="ends"><em>${l}</em><em>${r}</em></span></label>`;
    $('#panel').innerHTML = `<div class="scroll"><div class="dial"><div class="kt"><b>32</b><small>kt</small></div><div class="ct"></div><div class="gauge wide"><i></i><u></u></div><p class="now" aria-live="off"></p></div>
      <div class="sls">${sl('sst', 'Ocean temperature', 23, 31, 0.1, S.sst, 'cool', 'very warm')}${sl('shear', 'Wind shear', 0, 50, 1, S.shear, 'calm', 'hostile')}${sl('pos', 'Position', 0, 1, 0.01, 0, 'open Gulf', 'far inland')}</div>
      <h3>Four experiments</h3><ol class="tasks">${TASKS.map((t) => `<li data-t="${t.id}" class="${done.has(t.id) ? 'ok' : ''}"><span class="dot">${icon('check')}</span><span><b>${t.t}</b><small>${t.h}</small></span></li>`).join('')}</ol></div>
      <div class="go"><button class="btn rs">New storm</button><button class="btn primary pl">Play the game</button></div>`;
    $('.rs').onclick = () => { S.v = 32; S.was = 0; S.landAt = 0; S.pos = 0; S.posNow = 0; $('#s-pos').value = 0; read(); };
    $('.pl').onclick = () => app.play('daily');
    const read = () => { S.sst = +$('#s-sst').value; S.shear = +$('#s-shear').value; S.pos = +$('#s-pos').value; $('#o-sst').textContent = `${S.sst.toFixed(1)} °C`; $('#o-shear').textContent = `${S.shear} kt`; $('#o-pos').textContent = S.pos < 0.45 ? 'Over water' : S.pos < 0.6 ? 'At the coast' : 'Over land'; };
    $$('.sl input').forEach((i) => { i.oninput = read; }); read();
    stage.tracks = []; stage.windows = []; stage.setMarks([]); stage.wind = false; stage.drift = 0; stage.interactive = false; stage.setMode('sat'); stage.goal.night = 0; stage.goal.clouds = 0.6; stage.sizeBoost = 1;
    const seg = () => $$('#tools [data-l]').forEach((b) => b.setAttribute('aria-checked', b.dataset.l === stage.mode)); seg();
    $('#tools .seg').onclick = (e) => { const b = e.target.closest('[data-l]'); if (b) { stage.setMode(b.dataset.l); seg(); } };
    // name, degrees east and north of the center, weakest storm that shows it, label side
    const PARTS = [['Eye', 0, 0, 80, ''], ['Eyewall', -0.36, 0.36, 72, 'lt'], ['Dense overcast', 0.8, 1.05, 45, ''], ['Rainband', 1.5, -1.75, 34, ''], ['Outflow cloud', -1.35, -1.6, 50, 'lt']];
    let parts = null;
    $('#parts').onclick = (e) => { const on = !parts; e.currentTarget.setAttribute('aria-pressed', on); parts = on ? PARTS.map(([t, x, y, min, side]) => ({ el: el(`<span class="part ${side}"><i></i><b>${t}</b></span>`), x, y, min, lat: 0, lon: 0 })) : null; stage.setMarks(parts || []); stage.fly({ lon: stage.storms[0].lon, lat: stage.storms[0].lat, half: on ? 3.3 : HALF }, 700); };
    const p0 = this.storm(S); stage.storms = [p0]; app.settle(); stage.fly({ lon: p0.lon, lat: p0.lat, half: HALF }, 1500);
    const D = $('.dial'), kt = $('.kt b', D), ct = $('.ct', D), bar = $('.gauge i', D), mk = $('.gauge u', D), now = $('.now', D); let hold = 0;
    stage.onTick = (dt) => {
      const hrs = (dt / 1000) * HPS, mpi = mpiFromSst(S.sst); S.posNow += (S.pos - S.posNow) * (1 - Math.exp(-dt / 500));
      const st = this.storm(S), lf = st.lf; S.v = Math.max(18, S.v + intensityTendency(S.v, S.shear / MS_KT, mpi, lf) * hrs); S.was = Math.max(S.was, S.v); if (S.v < 40) S.was = S.v;
      if (lf > 0.5) { if (!S.landAt) S.landAt = S.v; } else if (lf < 0.2) S.landAt = 0;
      const old = stage.storms[0]; stage.storms = [{ ...st, v: S.v, clock: old ? old.clock : 5 }];
      if (!stage.trip) { stage.cam.lat += (st.lat - stage.cam.lat) * (1 - Math.exp(-dt / 400)); stage.cam.lon = st.lon; }
      if (parts) parts.forEach((q) => { q.lat = st.lat + q.y; q.lon = st.lon + q.x / Math.cos((st.lat * Math.PI) / 180); q.el.classList.toggle('gone', S.v < q.min || st.decay > 0.5); });
      const goal = lf > 0.5 ? 15 : steadyState(S.shear / MS_KT, mpi), v = kt5(S.v);
      if (this._v !== v) { this._v = v; kt.textContent = v; ct.textContent = strength(S.v); bar.style.background = catColor(S.v); }
      bar.style.width = `${(Math.min(165, S.v) / 165) * 100}%`; mk.style.left = `${(Math.min(165, goal) / 165) * 100}%`; mk.hidden = goal < 20;
      hold -= dt; if (hold <= 0) { hold = 350; now.classList.remove('say'); const g = kt5(goal); now.textContent = lf > 0.5 ? 'Over land. No evaporation, so there is nothing to feed the winds.' : S.sst < 25.5 ? 'The water is too cool to keep the thunderstorms going.' : S.shear >= 29 ? 'Shear this strong tears down the storm faster than the ocean can build it.' : S.v < goal * 0.93 ? `Growing. These conditions can support about ${g} kt.` : S.v > goal * 1.08 ? `Weakening toward the ${g} kt these conditions can support.` : `Holding near its limit of ${g} kt.`; }
      for (const t of TASKS) if (!done.has(t.id) && t.ok({ ...S, pos: S.posNow })) { done.add(t.id); store.set({ lab: [...done] }); $(`[data-t="${t.id}"]`).classList.add('ok'); now.textContent = t.say; now.classList.add('say'); $('#live').textContent = t.say; hold = 8000; track('lab_task', { id: t.id }); unlock([t.note]); }
    };
  }
  storm(S) { const lat = 25.2 + S.posNow * 8.6, lon = -89.2 + S.posNow * 1.2, lf = smooth(29.4, 31.2, lat); return { lat, lon, v: S.v, shear: S.shear, dir: 0.15, seed: 0.62, lf, decay: Math.max(lf * 0.85 * (S.v < 70 ? 1 : 0.6), S.sst < 25 ? 0.5 : 0), life: 1 }; }
}
