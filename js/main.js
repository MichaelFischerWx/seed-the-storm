/* main.js — boot, screens, home. */
import { Stage, SUN, reducedMotion } from './stage.js';
import { Game } from './game.js';
import { Daily, bestAce } from './daily.js';
import { Lab } from './lab.js';
import { openNotes, have, NOTES } from './notes.js';
import { readLink } from './share.js';
import { loadMonth } from './sim/era5.js';
import { grow, draw } from './sim/model.js';
import { BASINS, MONTHS, sizeOf } from './sim/deal.js';
import { facts, strength, fate } from './sim/story.js';
import { todayUTC, yesterday } from './score.js';
import { $, $$, icon, store, modal, track, toast, esc } from './ui/kit.js';

const app = {
  stage: null, game: null,
  /* Swap screens: the CSS lays out the shell from data-screen alone. */
  screen(name) {
    const st = this.stage; document.body.dataset.screen = name; document.body.classList.remove('charted', 'wait'); this.hold(); st.scene = null; st.onTick = null; st.onTap = null; st.after = null; st.ties = null; st.dots = null; st.zone = null; st.far = 1; st.windows = []; st.sizeBoost = null; st.sunGoal = SUN; st.orbit = false; st.goal.clouds = name === 'loading' ? 0 : 1; st.goal.night = 0;   // the sky clears while the next one loads
    if (name === 'home' || name === 'lab' || name === 'summary') st.view.sky = 0.5;
    for (const id of ['#panel', '#tools', '#bar']) { const e = $(id); if (id !== '#bar') e.replaceChildren(); e.scrollTop = 0; e.onclick = null; e.classList.remove('deep', 'open'); }
    $('#live').textContent = ''; $('#frame').replaceChildren();
  },
  /* A tap that changes the screen must not also press whatever lands under the finger. */
  hold(ms = 350) { document.body.classList.add('hold'); clearTimeout(this._hold); this._hold = setTimeout(() => document.body.classList.remove('hold'), ms); },
  settle() { const r = $('#frame').getBoundingClientRect(); if (r.width > 10 && r.height > 10) this.stage.frame = { x: r.left, y: r.top, w: r.width, h: r.height }; },

  home() {
    this.visit = null; if (this.game) this.game.over = true; this.game = null; const s = this.stage, S = store.get(), date = todayUTC(), done = S.daily && S.daily.date === date && S.daily.ace != null, half = !done && S.run && S.run.date === date, st = S.streak, streak = st && (st.last === date || st.last === yesterday(date)) ? st.n : 0;
    this.screen('home'); $('#bar').innerHTML = '';
    let basin = S.basin || 'atl'; const n = have().size, best = (S.best || {});
    $('#panel').innerHTML = `<h1>Seed the Storm</h1><p class="lede">Real weather, invented storms. Can you tell where one will grow the strongest?</p>
      <button class="btn primary daily"><span><b>${done ? 'See today’s result' : half ? 'Finish today’s forecast' : 'Play today’s forecast'}</b><small>${done ? `${S.daily.ace.toFixed(1)} ACE. New weather at midnight UTC` : half ? `${S.run.rows.length + (S.run.seed ? 1 : 0)} of 3 storms planted` : `Plant a storm in 3 oceans${bestAce() ? `. Your best: ${bestAce().toFixed(1)} ACE` : streak > 1 ? `. ${streak}-day streak` : ', anywhere you like'}`}</small></span>${icon('next')}</button>
      <div class="season"><button class="btn sgo"><span><b>Play a season</b><small></small></span>${icon('next')}</button>
        <div class="basins" role="radiogroup" aria-label="Ocean basin">${[...Object.values(BASINS).map((b) => [b.key, b.name]), ['mix', 'World tour']].map(([k, t]) => `<button role="radio" data-b="${k}">${t}</button>`).join('')}</div></div>
      <div class="duo"><button class="btn lab"><span><b>Storm Lab</b><small>${(S.lab || []).length ? `${S.lab.length} of 6 experiments done` : S.tipped ? 'Grow one and look inside' : 'New? Grow one first'}</small></span></button><button class="btn notes-b"><span><b>Field notes</b><small>${n} of ${NOTES.length} found</small></span></button></div>
      <p class="foot">Invented storms in real past weather. For real hurricanes, follow your official forecasts. <button class="link how">How it works</button></p>`;
    const paint = () => { $$('[data-b]').forEach((b) => b.setAttribute('aria-checked', b.dataset.b === basin)); $('.sgo small').textContent = best[basin] ? `Your best: ${best[basin]} points` : 'Pick the strongest of four, six times'; };
    $('.basins').onclick = (e) => { const b = e.target.closest('[data-b]'); if (b) { basin = b.dataset.b; store.set({ basin }); paint(); } }; paint();
    $('.daily').onclick = () => (done ? this.recap(S.daily) : this.play('daily')); $('.sgo').onclick = () => this.play(Game.season(this, basin)); $('.lab').onclick = () => new Lab(this).start(); $('.notes-b').onclick = () => openNotes(s); $('.how').onclick = about;
    s.tracks = []; s.setMarks([]); s.wind = false; s.interactive = false; s.setMode('sat'); s.goal.night = 1; s.drift = -1.1; s.goal.dim = 1;
    s.storms = [[23, -58, 138, 0.2, 5, 6], [16, -36, 62, 0.62, 12], [16, -113, 100, 0.8, 9], [21, 134, 150, 0.45, 4], [15, 158, 75, 0.9, 14], [16, 87, 85, 0.3, 14], [32, -72, 55, 0.7, 26], [18, -148, 110, 0.55, 6]].map(([lat, lon, v, seed, shear, cast]) => ({ lat, lon, v, seed, shear, cast, dir: 0.2, life: 1, clock: seed * 40 }));
    this.settle(); const small = innerWidth < 900; s.fly({ globe: small ? 1.9 : 1.02, lon: s._drawn ? s.cam.lon : -62, lat: small ? 21 : 17, dx: small ? 0 : 0.03, dy: small ? 0.22 : 0 }, 1800);
    // Then glide down beside the first of them as the sun gets low. Slow devices keep the globe.
    const hero = s.storms[0]; clearTimeout(this.dive); s.globe.lean(true);
    const dive = () => s.globe.ready([hero]).then(() => {
      if (document.body.dataset.screen !== 'home' || s._ms > 40 || reducedMotion()) return;
      if (!s.globe.leanReady()) { this.dive = setTimeout(dive, 300); return; }   // still being built: carry on turning
      s.globe.land('atl'); s.beside(hero, s.cam.R > s.h * 2 ? 2600 : 6000, { half: small ? 3.7 : 4.6, head: small ? -1.45 : -1.66, turn: 0.014, fy: small ? 0.16 : 0.05, dusk: true });
    }); this.dive = setTimeout(dive, this.been ? 0 : 1600); this.been = true;
    // Warm up round one once the page is quiet, unless the player asked to save data.
    clearTimeout(this.warm); if (!done && !(navigator.connection && navigator.connection.saveData)) this.warm = setTimeout(() => { if (!this.game) { this.ready = new Daily(this); this.ready.prepare(0).catch(() => {}); } }, 2500);
  },
  play(g) { this.visit = null; clearTimeout(this.warm); if (g === 'daily') { const d = store.get().daily, done = d && d.date === todayUTC() && d.ace != null; if (done) return this.recap(d); g = this.ready && this.ready.date === todayUTC() ? this.ready : new Daily(this); this.ready = null; } if (this.game) this.game.over = true; this.game = g; g.start(); },
  recap(d) { const g = new Daily(this); g.date = d.date; g.rows = d.rows; g.show(false); },
  confirmQuit(g) {
    const d = modal(`<h2>Leave this game?</h2><p>${g.mode === 'daily' && !g.practice ? 'Your storms so far are saved. You can finish today’s forecast until midnight UTC.' : 'Your score for this game will not be saved.'}</p><div class="go"><button class="btn" data-close>Keep playing</button><button class="btn primary" id="lv">Leave</button></div>`, 'small');
    $('#lv', d).onclick = () => { d.close(); this.home(); };
  },

  /* A shared link regrows one storm and lets you watch it. */
  async watch(q) {
    const me = this.visit = {}, s = this.stage, B = BASINS[q.basin]; this.screen('loading'); track('shared_open', { kind: 'storm', basin: q.basin }); s.goal.night = 0; s.drift = 0;
    $('#bar').innerHTML = `<button class="icon-btn" id="quit" aria-label="Back to menu">${icon('close')}</button><div class="where"><b>Shared storm</b></div>`; $('#quit').onclick = () => { if (this.game) this.game.over = true; this.home(); };
    $('#panel').innerHTML = `<div class="load"><h2>Someone grew this storm</h2><p class="sub">Loading ${MONTHS[q.month]} ${q.year}.</p><progress max="1" value="0"></progress></div>`; this.settle(); s.fly({ lon: B.view[0], lat: B.view[1], half: B.view[2] }, 1200);
    try {
      const env = await loadMonth(q.year, q.month, (k) => { const b = $('.load progress'); if (b) b.value = k; }); if (this.visit !== me) return;   // they left while it was loading
      env.basin = q.basin; env.atlantic = q.basin === 'atl'; env.start = Math.min(env.nDays - 1, q.day - 1);
      const [st, ...extra] = grow(env, [{ lat: q.lat, lon: q.lon }, ...(q.rest || [])]).map((r, i) => ({ ...r, i, look: i ? draw(r.seed, 80) : 0.42, cast: Math.floor(draw(q, 81) * 997) + i, size: sizeOf(r.seed, q.basin) })); Object.assign(st, { letter: 'S', name: 'This storm', mid: 'this storm' }); if (st.track.length < 6) throw new Error('empty track');
      await s.dress([st, ...extra]); if (this.visit !== me) return;
      const g = this.game = new Game(this); Object.assign(g, { mode: 'watch', i: 0, rounds: [0], pick: 0, call: 0, R: { env, storms: [st], extra, F: [facts(st)], basin: B, date: new Date(Date.UTC(q.year, q.month - 1, env.start + 1)) } });
      s.setEnv(env);
      g.race({ done: () => { this.screen('plant'); $('#panel').innerHTML = `<div class="head"><h2>It peaked as a ${esc(strength(st.peakV, B.term))}</h2><p class="sub">${esc(fate(st, facts(st)))} Think you can spot the next one?</p></div><div class="go"><button class="btn rp">Watch again</button><button class="btn primary pl">Play today’s forecast</button></div>`; this.settle(); g.park(st); $('.rp').onclick = () => this.watch(q); $('.pl').onclick = () => this.play('daily'); } });
    } catch (e) { console.error(e); if (this.visit !== me) return; toast('That storm could not be loaded'); this.home(); }
  },
};

function about() {
  modal(`<h2>How it works</h2>
    <h3>The daily</h3><ol class="steps"><li><b>Look.</b> You get the weather of a real day. Check the wind shear, humidity and ocean limit, and look ahead a few days.</li><li><b>Plant</b> one storm anywhere on warm, open ocean. The map shows where the winds will carry it.</li><li><b>Race the rival,</b> then see what a storm from every other spot would have made.</li></ol>
    <p><b>The score is ACE,</b> accumulated cyclone energy. It adds up the square of a storm’s winds every six hours, so a storm earns more the stronger it gets and the longer it lasts. Your score is the total of your three storms, and the game keeps your best.</p>
    <p><b>The rival</b> always starts at the spot that makes the most ACE in an average August, September or October. Days are chosen when that spot falls short, so you have to read the weather to get the most out of the day.</p>
    <h3>Seasons and the world tour</h3><p>Four young storms are on the map. Pick the one you think will grow strongest, and call how strong it will get. You get 100 points for picking the strongest storm, or part of that for coming close. 50 for its exact peak category, 25 if you are one off. You can double one round per game. Each unused recon flight is worth 15.</p>
    <h3>The science</h3>
    <p><b>The weather is real.</b> Winds, wind shear and humidity come from the ERA5 reanalysis, day by day, for a date between 1991 and 2020, over that month’s ocean limit (its potential intensity). The real storms of the day have been taken out. The storms you see are invented, and so are their names.</p>
    <p><b>The storms follow physics.</b> Each one drifts with the real steering winds. Its strength comes from FAST, a model by Kerry Emanuel that follows two things: the wind, and how moist the storm’s core is. Warm water powers the wind. Shear lets outside air into the core, and dry air does the most harm. Strong or slow storms also stir up cold water and weaken themselves. The strongest go through eyewall replacements, and storms that come close steer and shear each other.</p>
    <p><b>We checked it.</b> Grown from the birthplaces of 826 real storms it had not been tuned on, the model’s peak winds matched the real ones with a correlation of 0.70. That is good enough to learn from, and not good enough for real decisions.</p>
    <p><b>The clouds are real, the storms are not.</b> The cloud patterns come from NOAA’s GOES satellites: 55 scenes of real storms, from loose depressions to Category 5. Your device blends, turns and spins them live to match each invented storm’s strength, shear and surroundings, so what you see is a likeness and not a record. Rotation is slowed down so you can follow it, and in views from the side the clouds stand 1.5 times taller than life. The lightning is only for show. The Storm Lab’s inside view is a drawing of what is known about hurricanes, not part of the simulation.</p>
    <h3>Credits</h3><p>Contains modified Copernicus Climate Change Service information (ERA5). Real storm statistics from IBTrACS. Cloud imagery from NOAA GOES-16, 17 and 18. Land and night imagery from NASA Blue Marble and Black Marble. Regional land: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium. Coastlines and relief from Natural Earth. Upper-ocean climatology from the NOAA UFS replay. Intensity model after Emanuel (2017), with decay over land after Kaplan and DeMaria (1995).</p>`);
}

function boot() {
  try { app.stage = new Stage($('#sky'), $('#ink'), $('#marks')); } catch (e) {
    console.error(e); document.body.dataset.screen = 'nogl'; document.body.classList.remove('wait'); $('#panel').innerHTML = '<h1>Seed the Storm</h1><p class="lede">This game draws its storms with WebGL 2, and it could not start here. Try a recent version of Chrome, Safari, Firefox or Edge, with hardware acceleration turned on.</p>'; return;
  }
  window.__app = app; app.stage.globe.load('assets/').catch((e) => console.warn('base map:', e));
  const q = readLink(location.hash); if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  if (q && !q.old) app.watch(q); else { app.home(); if (q) toast('That link is from an older version. Here is today’s game instead', 4500); }
  addEventListener('hashchange', () => { const l = readLink(location.hash); if (l && !l.old) { history.replaceState(null, '', location.pathname + location.search); if (app.game) app.game.over = true; app.watch(l); } });
}
boot();
