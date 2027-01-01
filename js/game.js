/* game.js — the forecast shift: brief -> race -> debrief, then the summary. */
import { loadClimo } from './sim/era5.js';
import { integrate, whatIf, headingAt, kt5, catIndex, RACE_DAYS, landFraction, draw } from './sim/model.js';
import { BASINS, MONTHS, MON, rng, dealRound, seasonOf, isWarmOcean, grid3, sizeOf } from './sim/deal.js';
import { facts, fate, whyWinner, whyShort, events, strength } from './sim/story.js';
import { stormAt, reducedMotion, SUN, SUNWARD } from './stage.js';
import { cloudsOf } from './gfx/look.js';
import { raceChart } from './ui/chart.js';
import { scoreRound, rankFor, maxScore, RECON, RECON_PTS } from './score.js';
import { unlock, earned, noteCard } from './notes.js';
import * as board from './leaderboard.js';
import { shareGame, shareStorm } from './share.js';
import { portrait } from './ui/portrait.js';
import { $, $$, el, esc, icon, STORM, CAT, catChip, catColor, favor, shearColor, airColor, heatColor, gradient, shearWord, airWord, compass, store, toast, cue, track, plural } from './ui/kit.js';

const CALLS = ['<b>Storm</b><small>35–63</small>', '<b>1</b><small>64–82</small>', '<b>2</b><small>83–95</small>', '<b>3</b><small>96–112</small>', '<b>4</b><small>113–136</small>', '<b>5</b><small>137+</small>'];
/* How a storm that is no longer there went, for its card. */
export const gone = (s) => `${{ merged: 'Absorbed', 'left-basin': 'Left the basin', 'left-map': 'Left the tropics' }[s.end] || 'Dissipated'} on day ${Math.max(1, Math.ceil((s.track.length - 1) / 24))}`;
const CALL_SHORT = (c) => (c > 1 ? `Cat\u00a0${c - 1}` : c ? 'Storm' : 'Weak'), CALL_LONG = (c) => (c > 1 ? `Cat\u00a0${c - 1}` : c ? 'a tropical storm' : 'weaker still');
const LAYERS = [['sat', 'Satellite'], ['ir', 'Infrared', 'IR'], ['shear', 'Shear'], ['air', 'Humidity'], ['ocean', 'Ocean']];
const kts = (v) => `${kt5(v)}<small> kt</small>`;

export class Game {
  constructor(app) { this.app = app; this.stage = app.stage; this.over = false; }

  static season(app, basin) {
    const g = new Game(app); g.mode = 'season'; g.basin = basin; const mix = () => Object.keys(BASINS).map((k) => [Math.random(), k]).sort((a, b) => a[0] - b[0]).map((q) => q[1]);
    const rand = () => (Math.random() * 4294967296) >>> 0;
    g.rounds = basin === 'mix' ? ((a) => [...a, ...mix().filter((b) => b !== a[3])].slice(0, 6))(mix()).map((b, i) => ({ basin: b, month: seasonOf(BASINS[b])[i], seed: rand() }))   // every ocean once, then two more
      : seasonOf(BASINS[basin]).map((month) => ({ basin, month, seed: rand() }));
    return g;
  }

  start() {
    this.i = 0; this.score = 0; this.rows = []; this.double = true; this.recon = RECON; this.notes = [];
    track('game_start', { mode: this.basin });
    this.round();
  }
  get unit() { return 'points'; }
  /* What a round opens on once its weather has loaded. */
  open() { this.brief(); }
  get label() { return this.basin === 'mix' ? 'World tour' : `${BASINS[this.basin].name} season`; }

  /* Load + deal one round. Kept as a promise so the next one can be warming up
   * while the player reads the debrief. */
  prepare(i, onProgress) {
    const spec = this.rounds[i]; this.prep = this.prep || {};
    if (!this.prep[i]) {
      const job = { cb: onProgress }; this.prep[i] = job;
      job.p = (async () => {
        const { env, storms } = await dealRound(rng(spec.seed), spec.basin, spec.month, (k) => job.cb && job.cb(k), this.names || (this.names = new Set()));
        storms.forEach((s) => this.names.add(s.name));   // no name comes back within a game
        // Winners of different rounds wear different clouds, and so do the storms within a round.
        const top = storms.reduce((a, b) => (b.peakV > a.peakV ? b : a)).i, base = this.rounds[0].seed % 997; storms.forEach((s) => { s.cast = base + i + ((s.i - top + 4) % 4); });
        await this.stage.dress(storms);
        return { env, storms, F: storms.map(facts), basin: BASINS[spec.basin], date: new Date(Date.UTC(env.year, env.month - 1, env.start + 1)) };
      })();
      job.p.catch(() => { delete this.prep[i]; });
    }
    this.prep[i].cb = onProgress || this.prep[i].cb; return this.prep[i].p;
  }

  async round() {
    const { app, stage } = this, spec = this.rounds[this.i], B = BASINS[spec.basin];
    app.screen('loading'); this.bar();
    $('#panel').innerHTML = `<div class="load"><h2>${MONTHS[spec.month]}, ${B.name}</h2><p class="sub">Loading a real month of wind and ocean data.</p><progress max="1" value="0"></progress></div>`;
    stage.storms = []; stage.tracks = []; stage.setMarks([]); stage.windows = []; stage.wind = false; stage.setMode('sat'); stage.goal.night = 0; stage.drift = 0; stage.interactive = false;
    app.settle(); stage.fly({ lon: B.view[0], lat: B.view[1], half: B.view[2] }, 1700);
    track(this.mode === 'daily' ? 'daily_round' : 'basin_round', { basin: B.key, month: MON[spec.month], round: this.i + 1 });
    try {
      const t0 = performance.now(), R = await this.prepare(this.i, (k) => { const b = $('.load progress'); if (b) b.value = k; });
      await new Promise((r) => setTimeout(r, Math.max(0, 900 - (performance.now() - t0))));
      if (this.over) return;
      this.R = R; delete this.prep[this.i];
      stage.setEnv(R.env); this.open();
    } catch (e) {
      console.error(e); if (this.over) return;
      $('#panel').innerHTML = `<div class="load"><h2>The data did not load</h2><p class="sub">Check your connection and try again. Your score is safe.</p><button class="btn primary">Try again</button></div>`;
      $('#panel button').onclick = () => this.round();
    }
  }

  bar() {
    const n = this.rounds.length;
    $('#bar').innerHTML = `<button class="icon-btn" id="quit" aria-label="Leave game">${icon('close')}</button>
      <div class="where"><b>${this.label.replace(/ season$/, '<span class="ssn"> season</span>')}</b><span class="pips" role="img" aria-label="Round ${this.i + 1} of ${n}">${this.rounds.map((_, k) => `<i class="${k < this.i ? (this.rows[k].hit ? 'hit' : 'miss') : k === this.i ? 'now' : ''}"></i>`).join('')}</span></div>
      <div class="pts"><b>${this.total == null ? this.score : this.total}</b><span>${this.unit}</span></div>`;
    $('#quit').onclick = () => this.app.confirmQuit(this);
  }

  // ---- layer switcher, legend, outlook --------------------------------------
  /* extra: one more layer, [key, name, short name, legend, switch], drawn by the caller. */
  tools({ outlook = false, extra = null } = {}) {
    const { stage } = this, t = $('#tools'), list = extra ? [extra, ...LAYERS.filter((l) => l[0] !== 'ir')] : LAYERS; let on = !!extra;
    t.innerHTML = `<div class="seg" role="radiogroup" aria-label="Map layer">${list.map(([k, n, sm]) => `<button role="radio" data-l="${k}" aria-label="${n}">${sm ? `<span class="lg">${n}</span><span class="sm">${sm}</span>` : n}</button>`).join('')}</div>
      <button class="tog" id="wind" aria-pressed="false">${icon('wind')}<span>Winds</span></button>
      <div class="over"><div class="legend" hidden></div>
      ${outlook ? `<label class="out"><span>Look ahead</span><input type="range" min="0" max="7" step="1" value="0" aria-label="Look ahead: days from today"><output>Today</output></label>` : ''}</div>`;
    // The legend floats over the foot of the map, so the map and the buttons hold still while layers are compared.
    const paint = () => {
      const m = on ? extra[0] : stage.mode || 'sat', o = $('.out', t); if (extra) extra[4](on); if (o) { o.hidden = m !== 'shear' && m !== 'air' && !stage.wind; if (o.hidden && this.dayTo) { $('input', o).value = 0; $('input', o).oninput(); } } $$('[data-l]', t).forEach((b) => b.setAttribute('aria-checked', b.dataset.l === m));
      $('#wind').setAttribute('aria-pressed', stage.wind);
      const L = $('.legend', t); L.hidden = m === 'sat' && !stage.wind;
      L.innerHTML = on ? extra[3] : m === 'shear' ? `<b>Wind shear</b><i style="background:${gradient(shearColor, 0, 46)}"></i><span><em>0 kt, helps<span class="lg"> storms</span></em><em>45+, kills<span class="lg"> them</span></em></span>`
        : m === 'air' ? `<b>Humidity, 4 km up</b><i style="background:${gradient(airColor, 20, 88)}"></i><span><em>20%, <span class="lg">too </span>dry</em><em>90%, ideal</em></span>`
        : m === 'ocean' ? `<b>Ocean limit: winds this water can usually feed</b><i style="background:${gradient(heatColor, 40, 176)}"></i><span><em>40 kt</em><em><span class="lg">Cat 3</span><span class="sm">ocean limit</span></em><em>175 kt</em></span>`
          : m === 'ir' ? `<b>Cloud-top temperature</b><i style="background:linear-gradient(90deg,#1c1c1c,#ccc 48%,#1a80db 50%,#0d2b8c 58%,#0f9e47 65%,#f5e629 74%,#ed2914 83%,#33050a 90%,#eee)"></i><span><em>warm sea</em><em>−80 °C, <span class="lg">tallest</span><span class="sm">tall</span> storms</em></span>` : '<p>Winds push the storms along. Longer streaks are faster.</p>';
    };
    t.onclick = (e) => { const b = e.target.closest('[data-l]'); if (b) { on = !!extra && b.dataset.l === extra[0]; stage.setMode(on ? 'sat' : b.dataset.l); this.looked = true; paint(); if (document.body.dataset.screen === 'brief') cue(); } if (e.target.closest('#wind')) { stage.wind = !stage.wind; paint(); } };
    const o = $('.out input', t);
    if (o) o.oninput = () => { this.dayTo = +o.value; const d = new Date(+this.R.date + o.value * 864e5); $('.out output', t).textContent = +o.value ? `${d.getUTCDate()} ${MON[d.getUTCMonth() + 1]}` : 'Today'; if (document.body.dataset.screen !== 'brief') this.stamp(d);   // the table of storms stays on today, and so does its date
     
      if (document.body.dataset.screen === 'brief' && !this.ahead && +o.value) { this.ahead = true; cue('The weather in the days ahead', this.flown.set.size ? 'Only storms with a recon flight move with it' : 'The storms stay where they are today'); clearTimeout(this.tip); this.tip = setTimeout(() => { const c = $('.cue'); if (c && document.body.dataset.screen === 'brief') c.classList.remove('on'); }, 4200); } };
    this.paintTools = paint; paint();
  }
  /* The map gives and takes room as the legend and the sheet below it change, so re-aim. */
  fit(ms = 350) { const { stage } = this, h = stage.frame.h; this.app.settle(); if (Math.abs(h - stage.frame.h) > 4 && stage.aim && !stage.free) stage.fly(stage.aim, ms); }
  /* Phones: the forecast controls slide up once a storm is picked. Until then the map has the room. */
  sheet(open) {
    const p = $('#panel'), was = p.getBoundingClientRect().top; if (p.classList.contains('open') === open) return;
    p.classList.toggle('open', open); if (open) this.app.hold(); const dy = was - p.getBoundingClientRect().top; if (Math.abs(dy) < 2) return;
    if (!reducedMotion()) for (const e of [p, $('#tools')]) e.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
    this.fit(420);
  }
  stamp(d, names = MONTHS) { const s = $('#stamp'); if (s) s.innerHTML = `${d.getUTCDate()} ${names[d.getUTCMonth() + 1]}<span class="yr"> ${d.getUTCFullYear()}</span>`; }
  poses(hr, storms = this.R.storms.concat(this.R.extra || [])) {
    const veil = this.veil;                                 // storms stepping back while the winner is shown
    return storms.map((s, k) => { const old = this.stage.storms[k], p = stormAt(s, Array.isArray(hr) ? hr[k] || 0 : hr); if (veil && veil.who.has(k)) p.life *= 1 - veil.k; return { ...p, clock: old && old.seed === s.look ? old.clock : s.look * 40 }; });
  }
  marks(storms = this.R.storms) {
    this.mk = storms.map((s, i) => { const e = el(`<button class="mk" style="--c:${STORM[s.i]}" aria-label="${esc(s.name)}"><span class="badge">${s.letter}</span><span class="nm">${esc(s.tag || s.name)}</span></button>`); return { el: e, name: $('.nm', e), lat: s.track[0].lat, lon: s.track[0].lon, i }; });
    this.stage.setMarks(this.mk);
  }

  /* Which storm is shearing which at hour `hr`: always on the Shear layer, and for the picked storm on any layer. */
  tied(hr, only = -1, fade = 1) {
    const { stage } = this, S = this.R.storms, h = Math.round(hr); if (S.length < 2 || fade <= 0) return [];
    return S.flatMap((s, i) => { const p = s.track[h], q = p && p.torn > 3 && S[p.tornBy]; if (!q || !stage.storms[i] || h >= q.track.length || (stage.mode !== 'shear' && i !== only)) return []; return [{ id: i, a: stage.storms[p.tornBy], b: stage.storms[i], kt: Math.round(p.torn), alpha: fade * Math.min(1, (p.torn - 3) / 1.5) }]; });
  }

  // ---- 1. brief + forecast ---------------------------------------------------
  brief() {
    const { app, stage, R } = this, { storms, basin, env } = R;
    app.screen('brief'); stage.globe.land(basin.key); this.bar(); this.pick = -1; this.call = 0; this.useDouble = false; this.dayTo = 0; this.flown = this.flown && this.flown.i === this.i ? this.flown : { i: this.i, set: new Set() };
    const now = storms.map((s) => ({ p: s.track[2], h: headingAt(env, env.start, s.seed.lat, s.seed.lon, storms.filter((q) => q !== s).map((q) => ({ ...q.seed, v: 35 }))) }));
    $('#panel').classList.remove('open'); $('#panel').innerHTML = `
      <button class="grab" aria-label="Show more of the map"></button><div class="head"><h2>Which storm will grow the strongest?</h2><p class="sub"><span id="stamp"></span>. Low shear, moist air and a high ocean limit help storms grow. Winds are in knots (kt).</p></div>
      <div class="storms" role="radiogroup" aria-label="Pick a storm"><div class="cols" aria-hidden="true"><span class="scale"><span><i style="background:${shearColor(4)}"></i>helps</span><span><i style="background:${shearColor(36)}"></i>hurts</span></span><span>Shear<small>kt</small></span><span>Humidity<small>%</small></span><span>Ocean limit<small>kt</small></span><span>Moving<small>kt</small></span></div>
        ${storms.map((s, i) => `<button role="radio" aria-checked="false" class="storm" data-i="${i}" style="--c:${STORM[i]}"><span class="who"><span class="badge">${s.letter}</span><b>${esc(s.name)}</b></span>
          <span class="m"><i style="background:${favor.shear(now[i].p.shear)}"></i>${Math.round(now[i].p.shear)}</span><span class="m"><i style="background:${favor.rh(now[i].p.rh)}"></i>${Math.round(now[i].p.rh)}</span><span class="m"><i style="background:${favor.mpi(now[i].p.mpi)}"></i>${Math.round(now[i].p.mpi / 5) * 5}</span><span class="m">${compass(now[i].h.dir)} ${Math.round(now[i].h.kt)}</span></button>`).join('')}</div>
      <p class="tap"></p>
      <button class="btn recon" disabled>${icon('plane')}<span></span></button>
      <fieldset class="call" disabled><legend><span>How strong will it get?</span><small>Category and peak kt</small></legend><div role="radiogroup" aria-label="Peak category">${CALLS.map((c, k) => `<button role="radio" aria-checked="false" data-c="${k + 1}" style="--k:${CAT[k + 1]}">${c}</button>`).join('')}</div></fieldset>
      <div class="go">${this.double ? `<button class="tog dbl" aria-pressed="false" title="Double this round's points. One use per game.">${icon('star')}<span>Double points</span></button>` : ''}<button class="btn primary lock" disabled>Pick a storm</button></div>`;
    this.stamp(R.date); this.tools({ outlook: true });
    stage.storms = this.poses(0); this.marks(); stage.interactive = true; app.settle();
    const around = storms.flatMap((s) => [[7, 0], [-6, 0], [0, 9], [0, -11]].map(([a, b]) => ({ lat: Math.max(1, s.seed.lat + a), lon: s.seed.lon + b })));
    this.home = { points: around, pad: 14, max: innerWidth < 900 ? 11 : 24, floor: -2, sag: 0.45 }; stage.fly(this.home, 1300);
    const ui = () => {
      const s = storms[this.pick], left = this.recon, done = s && this.flown.set.has(this.pick);
      $$('.storm').forEach((b, i) => b.setAttribute('aria-checked', i === this.pick)); this.mk.forEach((m, i) => m.el.classList.toggle('on', i === this.pick));
      $$('[data-c]').forEach((b) => b.setAttribute('aria-checked', +b.dataset.c === this.call));
      const rb = $('.recon'); rb.disabled = !s || done || !left; $('span', rb).textContent = !s ? left > 1 ? `${left} recon flights, worth ${RECON_PTS} points each if unused` : left ? `1 recon flight, worth ${RECON_PTS} points if unused` : 'No recon flights left' : done ? `Recon shows ${s.name}’s next 5 days` : left ? `See ${s.name}’s next 5 days (${left} flight${left > 1 ? 's' : ''} left)` : 'No recon flights left';
      $('.call').disabled = !s; $('.call legend span').textContent = s ? `How strong will ${s.name} get?` : 'How strong will it get?';
      $('.tap').textContent = s ? `Tap ${s.name} again to finish your forecast.` : 'Check the map layers, then tap a storm.';
      const lb = $('.lock'); lb.disabled = !s || !this.call; lb.textContent = !s ? 'Pick a storm' : !this.call ? 'Call its peak' : 'Lock in forecast';
      stage.tracks = [...this.flown.set].map((i) => ({ pts: storms[i].track, upto: 120, color: STORM[i], width: 3, ticks: true, labels: true }));
    };
    let near = false; const choose = (i) => { if (near && i !== this.pick) { near = false; stage.fly(this.home, 700); } this.pick = i; ui(); this.sheet(true); }; $('.grab').onclick = () => this.sheet(false);
    $$('.storm').forEach((b) => { b.onclick = () => choose(+b.dataset.i); }); this.mk.forEach((m) => { m.el.onclick = () => choose(m.i); });
    $$('[data-c]').forEach((b) => { b.onclick = () => { this.call = +b.dataset.c; ui(); }; });
    $('.recon').onclick = () => { this.recon--; this.flown.set.add(this.pick); track('recon', { round: this.i + 1 }); ui();
      const path = storms[this.pick].track.slice(0, 121).filter((_, k) => k % 12 === 0), phone = innerWidth < 900; near = phone;
      stage.fly(phone ? { points: path.flatMap((q) => [{ lat: q.lat + 3, lon: q.lon + 3 }, { lat: q.lat - 3, lon: q.lon - 5 }]), pad: 12, max: 14 } : { points: path.concat(around), pad: 16, max: this.home.max }, 900); };
    const db = $('.dbl'); if (db) db.onclick = () => { this.useDouble = !this.useDouble; db.setAttribute('aria-pressed', this.useDouble); };
    $('.lock').onclick = () => this.race();
    arrows($('.storms')); arrows($('.call'));
    // Looking ahead: a storm that recon has flown moves along its known path, so you can see what it will meet.
    stage.onTick = (dt) => {
      stage.view.day += (this.dayTo - stage.view.day) * (1 - Math.exp(-dt / 220)); if (!this.flown.set.size) return;
      stage.storms = this.poses(storms.map((_, i) => (this.flown.set.has(i) ? Math.min(120, stage.view.day * 24) : 0))); stage.storms.forEach((p, i) => { if (this.mk[i]) { this.mk[i].lat = p.lat; this.mk[i].lon = p.lon; } });
    };
    stage.ties = () => this.tied(2, this.pick, 1 - 2 * stage.view.day);
    ui(); if (this.i === 0 && !store.get().tipped && innerWidth >= 900) { store.set({ tipped: 1 }); cue('Try Shear, Humidity and Ocean first', 'They show what each storm is heading into'); clearTimeout(this.tip); this.tip = setTimeout(() => { const c = $('.cue'); if (c && document.body.dataset.screen === 'brief') c.classList.remove('on'); }, 6500); }
  }

  // ---- 2. the race -----------------------------------------------------------
  race(opts = {}) {
    const { app, stage, R } = this, { storms, basin, F } = R, solo = storms.length === 1;
    if (!solo) this.prepare2(); stage.globe.lean(true); app.screen('race'); stage.globe.land(basin.key); stage.setMode('sat'); stage.wind = false;
    const life = Math.max(...storms.map((s) => s.track.length - 1)), lastPeak = Math.max(...storms.map((s) => s.peakHr));
    const end = Math.min(RACE_DAYS * 24, opts.whole ? life + 6 : Math.max(lastPeak + 30, Math.min(life + 6, lastPeak + 96))), you = opts.you || `You: ${CALL_SHORT(this.call)}`;
    $('#panel').innerHTML = `<div class="lanes n${storms.length}">${storms.map((s, i) => `<div class="lane ${i === this.pick && !solo ? 'mine' : ''}" data-i="${i}" style="--c:${STORM[s.i]}"><div class="win"></div>
        <div class="cap"><div class="who"><span class="badge">${s.letter}</span><b>${esc(s.name)}</b>${i === this.pick && !solo ? `<em>${you}</em>` : ''}</div><div class="kt"><b></b><small>kt</small><span class="top${opts.sum ? ' sum' : ''}"></span></div><div class="ct"></div>
        <div class="gauge"><i></i><u></u>${i === this.pick && this.call ? `<q style="left:${callPos(this.call)}%" title="Your call"></q>` : ''}</div></div></div>`).join('')}</div>`;
    this.tools(); $('#tools').insertAdjacentHTML('beforeend', `<div class="time"><div><b id="day">Day 0</b><span id="stamp"></span></div><button class="icon-btn lay" id="lay" aria-label="Map layers" aria-expanded="false">${icon('layers')}</button><button class="icon-btn" id="pp" aria-label="Pause">${icon('pause')}</button><button class="icon-btn txt" id="spd" aria-label="Playback speed">1×</button><button class="icon-btn" id="skip" aria-label="Skip to the result">${icon('skip')}</button></div>`);
    this.marks(); app.settle();
    let hr = 0, play = true, speed = 1, slow = 0, slowed = 0, hold = 0, finished = false; const seen = new Set(), ev = storms.flatMap((s, i) => events(s, basin.term).map((e) => ({ ...e, i }))).sort((a, b) => a.hr - b.hr).filter((e, k, all) => !e.pair || all.findIndex((q) => q.pair === e.pair) === k);
    const lanes = $$('.lane'), refs = lanes.map((l) => ({ kt: $('.kt b', l), ct: $('.ct', l), bar: $('.gauge i', l), pk: $('.gauge u', l), top: $('.top', l), l }));
    stage.windows = lanes.map((l, i) => ({ el: $('.win', l), storm: () => stage.storms[i], ax: innerWidth < 900 ? 0.5 : 0.31, ay: innerWidth < 900 ? 0.46 : 0.5, fit: innerWidth < 900 ? 1.05 : 1, round: 14, span: 10 }));
    const finish = () => { if (finished) return; finished = true; stage.onTick = null; this.reveal(opts.done); };
    $('#pp').onclick = (e) => { play = !play; e.currentTarget.innerHTML = icon(play ? 'pause' : 'play'); e.currentTarget.setAttribute('aria-label', play ? 'Pause' : 'Play'); };
    $('#spd').onclick = (e) => { speed = speed === 1 ? 2 : speed === 2 ? 0.5 : 1; e.currentTarget.textContent = speed === 0.5 ? '½×' : `${speed}×`; };
    $('#skip').onclick = finish; $('#lay').onclick = (e) => { const on = $('#tools').classList.toggle('all'); e.currentTarget.setAttribute('aria-expanded', on); app.settle(); };
    stage.interactive = true; stage.free = false; this.lines = []; this.airtime = 0; let camT = 0, lead = -1;
    stage.ties = () => this.tied(hr);
    stage.onTick = (dt) => {
      this.speak(dt, hr, speed); if (opts.each) opts.each();
      const boost = slow > 0 ? 0.28 : 1; if (slow > 0) slow -= dt;
      if (play) hr = Math.min(end, hr + (dt / 1000) * 10.5 * speed * boost);
      stage.view.day = hr / 24; stage.storms = this.poses(hr);
      stage.tracks = storms.map((s, i) => ({ pts: s.track, upto: Math.min(hr, s.track.length - 1), color: STORM[s.i], width: i === this.pick ? 3.2 : 2.2, alpha: 0.95 }));
      const P = stage.storms.slice(0, storms.length); let top = 0; P.forEach((p, i) => { if (opts.sum ? opts.sum(i, hr) > opts.sum(top, hr) : p.peak > P[top].peak + 0.5) top = i; });
      P.forEach((p, i) => {
        const r = refs[i], m = this.mk[i]; m.lat = p.lat; m.lon = p.lon; m.el.classList.toggle('gone', p.life < 0.05); if (hr > 0 && i === this.pick) m.el.classList.add('on');
        const v = p.life < 0.05 ? 0 : kt5(p.v); if (r.v !== v) { r.v = v; r.kt.textContent = v || '–'; r.ct.textContent = v ? strength(p.v, basin.term) : gone(storms[i]); r.bar.style.width = `${(Math.min(165, v) / 165) * 100}%`; r.bar.style.background = catColor(p.v); r.l.classList.toggle('gone', !v); }
        r.pk.style.left = `${(Math.min(165, p.peak) / 165) * 100}%`; const tx = opts.sum ? `${opts.sum(i, hr).toFixed(1)} ACE` : `Peak ${Math.max(v, kt5(p.peak))}`; if (r.tx !== tx) r.top.textContent = r.tx = tx;
      });
      if (!solo && top !== lead && hr > 18) { lead = top; lanes.forEach((l, i) => l.classList.toggle('lead', i === top)); }
      $('#day').textContent = `Day ${Math.floor(hr / 24) + 1}`; this.stamp(new Date(+R.date + hr * 36e5), MON);
      for (const e of ev) if (hr >= e.hr && !seen.has(e)) { seen.add(e); if (hr - e.hr < 12) { this.say(e); if (e.big && slowed < 3 && speed < 2) { slow = 1500; slowed++; } } }
      camT -= dt; if (!stage.free && camT <= 0 && !stage.trip) { camT = 1600; const live = P.filter((p) => p.life > 0.3); if (live.length) stage.fly({ points: live.flatMap((p) => [[7, 0], [-7, 0], [0, 9], [0, -9]].map(([a, b]) => ({ lat: p.lat + a, lon: p.lon + b }))), pad: 16, max: innerWidth < 900 ? 13 : 24 }, 1500); }
      if (hr >= end) { hold += dt; if (hold > 1300) finish(); }
    };
  }
  prepare2() { if (this.i + 1 < this.rounds.length) this.prepare(this.i + 1).catch(() => {}); }
  /* One line of commentary at the foot of the map. Lines queue, so two storms never talk over each other. */
  say(e) { this.lines.push(e); $('#live').textContent = e.t; }
  speak(dt, hr, speed) {
    const { storms } = this.R;
    const STEP = { hurricane: 2, major: 4, cat5: 6 }, RANK = { cat5: 9, land: 7, ri: 6, major: 6, erc: 5, end: 4, hurricane: 4, pair: 3 }, rank = (e) => (e.big ? 3 : 0) + (RANK[e.k] || 2);
    const now = (e) => this.stage.storms[e.i] || {}, over = (e) => (e.k === 'end' ? false : now(e).life < 0.05 || (STEP[e.k] && catIndex(now(e).v) < STEP[e.k]) || (e.k === 'land' && now(e).v < 0.72 * storms[e.i].track[e.hr].v));
    const L = (this.lines = this.lines.filter((e) => hr - e.hr <= (e.big ? 18 : 11) && !over(e)));   // a line that no longer matches the cards is dropped, not read out late
    this.airtime -= dt; const c = $('.cue'); if (this.air && this.airtime > 0 && over(this.air)) this.airtime = 0; if (this.airtime > 0 && !(L.length && this.airtime < 1400)) return;
    const e = L.sort((a, b) => rank(b) - rank(a) || a.hr - b.hr).shift(); this.air = e; if (!e) { if (this.airtime < -300 && c) c.classList.remove('on'); return; }
    this.airtime = speed > 1 ? 2000 : 3200; cue(e.t, e.d, e.s); const m = this.mk[e.i].el; m.classList.remove('ping'); void m.offsetWidth; m.classList.add('ping');
  }

  /* The answer: rewind to the strongest storm at its peak and fly in beside it while
   * the wind counts up. Each storm drops out as the count passes its peak, and only
   * when one is left does its name appear. */
  reveal(done = () => this.debrief()) {
    const { app, stage, R } = this, solo = R.storms.length === 1, S = solo ? {} : scoreRound(R.storms, this.pick, this.call, false), w = R.storms[solo ? 0 : S.winner], v = kt5(w.peakV);
    if (reducedMotion()) return done();
    app.screen('reveal'); if (this.mode !== 'watch') this.bar(); stage.windows = []; stage.tracks = []; stage.setMarks([]); stage.setMode('sat'); stage.interactive = false; stage.sizeBoost = 1;
    const LEFT = ['', 'One', 'Two', 'Three', 'Four'], peak = R.storms.map((s) => kt5(s.peakV)), badge = `<span class="badge" style="--c:${STORM[w.i]}">${w.letter}</span>`;
    $('#panel').innerHTML = `<div class="who">${solo ? `${badge}<span>At its strongest</span>` : '<span>Four still climbing</span>'}</div><div class="ttl${solo ? ' on' : ''}"><h2>${esc(w.name)}</h2></div><div class="kt"><b>35</b><small>kt</small></div><div class="ct"><span>${strength(35, R.basin.term)}</span></div>${solo ? '' : `<div class="four" aria-hidden="true">${R.storms.map((s, i) => `<span class="fst"><span class="badge" style="--c:${STORM[i]}">${s.letter}</span>${i === this.pick ? '<i>Your pick</i>' : ''}<b>${peak[i]}</b></span>`).join('')}</div>`}`;
    app.settle(); let named = false, left = 4; const chips = $$('#panel .four .fst');
    const name = () => {
      named = true; $('#live').textContent = `${w.name} ${solo ? 'peaked' : 'was the strongest,'} at ${v} knots.`; if (solo) return;
      $('#panel .who').innerHTML = `${badge}<span>${S.hit ? (S.tied ? 'Your pick tied for the strongest' : 'Your pick was the strongest') : 'The strongest storm'}</span>`;
      $('#panel .ttl').classList.add('on'); chips.forEach((c, i) => c.classList.add(peak[i] === v ? 'last' : 'fell'));
    };
    if (solo) name();
    // A big neighbor would steal the picture: any that would stand near the winner fades out on the way down.
    this.veil = { k: 0, who: new Set(R.storms.map((s, i) => i).filter((i) => { const q = stormAt(R.storms[i], w.peakHr), t = w.track[w.peakHr]; return R.storms[i] !== w && q.v > Math.max(40, 0.45 * v) && Math.hypot(q.lat - t.lat, (((q.lon - t.lon + 540) % 360) - 180) * Math.cos((t.lat * Math.PI) / 180)) < 17; })) };
    // Dive from the map to a window seat beside the storm, then circle it slowly.
    const top = w.track[w.peakHr], tall = stage.h > stage.w;
    stage.beside({ lon: top.lon, lat: top.lat, size: w.size }, 2300, { tilt: tall ? 0.98 : 1.13, turn: 0.09, head: SUNWARD, fy: tall ? -0.14 : 0.04 });
    let hr = stage.view.day * 24, t = 0, gone = false, said = 35; const n = $('#panel .kt b'), word = $('#panel .ct span'), climb = solo ? 1500 : 2900, next = () => { if (gone) return; gone = true; removeEventListener('pointerdown', next); removeEventListener('keydown', next); stage.sizeBoost = null; if (!this.over) done(); };
    setTimeout(() => { if (!gone) { addEventListener('pointerdown', next); addEventListener('keydown', next); } }, 500);   // any tap or key moves on
    stage.onTick = (dt) => {
      t += dt; this.veil.k = Math.min(1, t / 900); hr += (w.peakHr - hr) * (1 - Math.exp(-dt / 260)); stage.view.day = hr / 24; stage.storms = this.poses(hr);
      const k = Math.min(1, Math.max(0, (t - 600) / climb)); const now = kt5(35 + (v - 35) * (1 - (1 - k) ** (solo ? 3 : 1.7)));
      if (now !== said) { const c = catIndex(now); n.textContent = now; if (c !== catIndex(said)) { word.textContent = strength(now, R.basin.term); n.style.color = CAT[c]; word.animate([{ transform: 'scale(1.16)' }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(.2, .8, .3, 1)' }); } said = now; }
      if (!named) {
        chips.forEach((c, i) => { if (now > peak[i] && !c.classList.contains('fell')) { c.classList.add('fell'); left--; } });
        const m = `${LEFT[left]} still climbing`, h = $('#panel .who span'); if (left > 1 && h.textContent !== m) h.textContent = m; if (left < 2 || k === 1) name();
      }
      if (now === v && !solo) $('#panel .four').classList.add('done');
      if (t > (solo ? 5800 : 7400)) next();
    };
  }

  // ---- 3. debrief ------------------------------------------------------------
  async debrief() {
    const { app, stage, R } = this, { storms, F, basin, env } = R, S = scoreRound(storms, this.pick, this.call, this.useDouble), w = storms[S.winner], mine = storms[this.pick];
    if (this.useDouble) this.double = false; this._hk = null;
    this.score += S.total; this.rows[this.i] = { hit: S.hit, total: S.total, basin: basin.key, month: env.month, year: env.year, name: mine.name, letter: mine.letter, mine: S.mine, best: S.best, winner: w.name, call: this.call, off: S.off, double: S.double, art: { seed: w.look, cast: w.cast, size: w.size, shear: Math.round(w.track[w.peakHr].shear) }, near: !S.hit && S.pts >= 40 }; if (S.tied) this.rows[this.i].winner = storms.filter((s) => kt5(s.peakV) === S.best).map((s) => s.name).join(' and ');
    (this.log = this.log || [])[this.i] = { basin: basin.key, storms: storms.map((s, i) => ({ pts: s.track, name: s.name, v: kt5(s.peakV), at: s.track[s.peakHr], win: i === S.winner, mine: i === this.pick })) };
    this.top = !this.top || S.best > kt5(this.top.s.peakV) ? { s: w, R } : this.top;
    const fresh = unlock(earned(storms, F, env), 2); this.notes.push(...fresh.map((n) => n.id));
    app.screen('debrief'); this.bar();
    const last = this.i === this.rounds.length - 1, term = basin.term, both = (j) => storms.filter((s) => kt5(s.peakV) === S.best).map((s) => s.name).join(j);
    const head = S.hit ? (S.tied ? `${S.off === 0 ? 'Perfect call' : 'You called it'}. ${w.name} tied for the strongest.` : S.off === 0 ? `Perfect call. ${w.name} was the one.` : `You called it. ${w.name} was the strongest.`) : S.tied ? `${S.pts >= 40 ? 'So close. ' : ''}${both(' and ')} tied at ${S.best} kt.` : S.pts >= 40 ? `So close. ${w.name} edged it.` : `${w.name} took this one.`;
    const parts = [[S.hit ? 'Right storm' : `${mine.name} reached ${S.mine} of ${S.best} kt`, S.pts], [S.off === 0 ? 'Right category' : `You said ${CALL_SHORT(this.call)}, it was ${CALL_LONG(catIndex(S.mine))}`, S.callPts]];
    $('#panel').innerHTML = `<div class="hero"><div class="win"></div><div class="cap"><div class="who"></div><div class="kt"><b></b><small>kt</small></div><div class="ct"></div><div class="src"></div></div></div><div class="scroll">
      <div class="top"><h2 tabindex="-1">${esc(head)}</h2><p class="reason">${esc(whyShort(w, storms))}</p></div>
      <div class="tally">${parts.map(([t, n]) => `<div><b>${n}</b><span>${esc(t)}</span></div>`).join('')}<div class="sum"><b>+${S.total}</b><span>${S.double ? 'doubled (×2)' : 'this round'}</span></div></div>
      <div class="pickers" role="tablist" aria-label="Storm to inspect">${storms.map((s, i) => `<button role="tab" data-i="${i}" style="--c:${STORM[i]}"${i === this.pick ? ' class="mine"' : ''}><span class="badge">${s.letter}</span><b>${kt5(s.peakV)}</b>${i === this.pick ? '<em>Your pick</em>' : ''}</button>`).join('')}</div>
      <div class="chart"></div>
      <div class="why"><h3>Why ${esc(w.name)}?</h3><p>${esc(whyWinner(w, storms))} ${esc(fate(w, F[S.winner]))}</p>${S.hit ? '' : `<h3>What happened to ${esc(mine.name)}?</h3><p>${esc(fate(mine, F[this.pick]))} It peaked as a ${strength(mine.peakV, term)}, and you called ${this.call === 1 ? 'a tropical storm' : `Category ${this.call - 1}`}.</p>`}<p class="climo"></p></div>
      <div class="what"></div>
      ${fresh.length ? `<h3 class="nh">New field note${fresh.length > 1 ? 's' : ''}</h3>${fresh.slice(0, 2).map((n) => noteCard(stage, n, true)).join('')}${fresh.length > 2 ? '' : ''}` : ''}
      <details><summary>Compare the numbers</summary><table><thead><tr><th>Storm</th><th>Peak</th><th>Shear</th><th>Humidity</th><th>Ocean limit</th><th>ACE</th></tr></thead><tbody>${storms.map((s, i) => `<tr><th><span class="badge" style="--c:${STORM[i]}">${s.letter}</span> ${esc(s.name)}</th><td>${kt5(s.peakV)} kt</td><td>${Math.round(F[i].upShear)} kt</td><td>${Math.round(F[i].upRh)}%</td><td>${Math.round(F[i].upMpi)} kt</td><td>${s.ace.toFixed(1)}</td></tr>`).join('')}</tbody></table><p class="sub">Shear, humidity and ocean limit are averages from the start to each storm’s peak. ACE sums the energy of a storm’s whole life.</p></details>
      <button class="btn plant">${icon('aim')}Plant your own storm in this weather</button></div>
      <div class="go">${last ? '' : `<button class="btn icon-btn sh" aria-label="Share this storm">${icon('share')}</button>`}<button class="btn primary nx">${last ? 'See your final score' : 'Next round'}</button></div>`;
    this.inspect(storms, { sel: S.winner, pair: S.hit ? null : [w, mine] });
    $('.nx').onclick = () => { this.chart.destroy(); if (last) this.finish(); else { this.i++; this.round(); } };
    const sh = $('.sh'); if (sh) sh.onclick = () => shareStorm(stage, R, storms[this.sel]);
    $('.plant').onclick = () => this.plant(S.best);
    $('h2').focus({ preventScroll: true }); $('#live').textContent = `${head} Plus ${S.total} points.`;
    loadClimo().then((c) => { const e = $('.climo'); const t = c && percentile(c, basin.key, env.month, w.peakV); if (e && t) e.innerHTML = `${esc(w.name)}’s ${S.best} kt beats about <b>${t}%</b> of the real ${MONTHS[env.month]} storms in the ${basin.place || basin.name} from 1991 to 2020.`; });
  }

  /* The part of a results page that follows one storm at a time: its close-up, its chart,
   * its track on the map and its what-ifs. sel: the storm to open on. pair: frame these
   * two first on a phone. */
  inspect(storms, { sel, pair = null }) {
    const { app, stage, R } = this, { env, basin } = R, term = basin.term, C = (i) => STORM[storms[i].i];
    this.tools(); stage.interactive = true; stage.windows = [{ el: $('.hero .win'), storm: () => (stage.storms[this.sel] && stage.storms[this.sel].life > 0.02 ? stage.storms[this.sel] : { ...stage.storms[this.sel] }), ax: 0.36, ay: 0.5, fit: 1.3, span: 11, round: 18 }];
    this.marks(storms); this.sel = sel; this.hrTo = storms[sel].peakHr; let hr = stage.view.day * 24;
    const chart = raceChart($('.chart'), storms, { sel: this.sel, hr: this.hrTo, onScrub: (h) => { this.hrTo = h; } }); this.chart = chart;
    const pickTab = (i) => { this.sel = i; this.hrTo = storms[i].peakHr; $$('.pickers button').forEach((b, k) => b.setAttribute('aria-selected', k === i)); chart.select(i, this.hrTo); replays(env, storms[i]); this.mk.forEach((m, k) => m.el.classList.toggle('on', k === i)); if (innerWidth < 900) aim([storms[i]]); };
    const aim = (list) => stage.fly({ points: list.flatMap((s) => s.track.filter((_, k) => k % 24 === 0 && k <= Math.max(s.peakHr + 72, 120)).flatMap((p) => [{ lat: p.lat + 3, lon: p.lon + 4 }, { lat: p.lat - 3, lon: p.lon - 4 }])), pad: innerWidth < 900 ? 34 : 14, min: innerWidth < 900 ? 4.6 : 3, max: innerWidth < 900 ? 12 : 20 }, 1100);
    $$('.pickers button').forEach((b) => { b.onclick = () => pickTab(+b.dataset.i); }); this.mk.forEach((m) => { m.el.onclick = () => pickTab(m.i); }); arrows($('.pickers'));
    app.settle(); pickTab(sel); if (innerWidth < 900 && pair) aim(pair);   // start with the winner and the player's own pick both in view
    // Phones: reading on opens the sheet up; back at the top it returns to the map.
    const sc = $('.scroll'), P = $('#panel'); P.classList.remove('deep'); if (innerWidth < 900 && innerHeight > innerWidth) sc.addEventListener('scroll', () => { const deep = P.classList.contains('deep'); if (deep ? sc.scrollTop <= 0 : sc.scrollTop > 36) P.classList.toggle('deep', !deep); }, { passive: true });
    if (innerWidth >= 900) aim(storms);
    const H = $('.hero'), hk = $('.kt b', H), hc = $('.ct', H), hw = $('.who', H), hs = $('.src', H);
    stage.onTick = (dt) => {
      if (this.veil && (this.veil.k -= dt / 900) <= 0) this.veil = null;
      hr += (this.hrTo - hr) * (1 - Math.exp(-dt / 180)); stage.view.day = hr / 24; stage.storms = this.poses(hr, storms);
      stage.storms.forEach((p, i) => { this.mk[i].lat = p.lat; this.mk[i].lon = p.lon; this.mk[i].el.classList.toggle('gone', p.life < 0.05); });
      stage.tracks = storms.map((s, i) => ({ pts: s.track, color: C(i), width: i === this.sel ? 3.5 : 2, alpha: i === this.sel ? 1 : 0.55, ticks: i === this.sel })).sort((a, b) => a.width - b.width);
      const p = stage.storms[this.sel], s = storms[this.sel], key = `${this.sel}|${kt5(p.v)}|${p.life < 0.05}`;
      if (key !== this._hk) { this._hk = key; hw.innerHTML = `<span class="badge" style="--c:${C(this.sel)}">${s.letter}</span><b>${esc(s.tag || s.name)}</b>`; hk.textContent = p.life < 0.05 ? '–' : kt5(p.v); hc.textContent = p.life < 0.05 ? gone(s) : strength(p.v, term); hs.textContent = p.life < 0.05 ? '' : `Clouds from ${cloudsOf(p, innerWidth < 900)}`; }
    };
    stage.onTick(0);
  }

  // ---- plant your own --------------------------------------------------------
  plant(beat) {
    const { app, stage, R } = this, { env, basin } = R; app.screen('plant'); if (this.chart) this.chart.destroy();
    stage.windows = []; stage.tracks = []; stage.setMarks([]); stage.storms = []; stage.view.day = 0; this.dayTo = 0;
    $('#panel').innerHTML = `<div class="head"><h2>Plant your own storm</h2><p class="sub">Same date, same weather, no other storms. Tap warm, open ocean to place it, then see if it can beat <b>${beat} kt</b>.</p></div><p class="spot sub"></p><div class="go"><button class="btn bk">Back to results</button><button class="btn primary gr" disabled>Tap the map first</button></div>`;
    this.tools({ outlook: true }); stage.setMode('shear'); stage.wind = true; this.paintTools(); app.settle(); stage.fly({ lon: basin.view[0], lat: basin.view[1], half: basin.view[2] }, 900);
    stage.onTick = (dt) => { stage.view.day += (this.dayTo - stage.view.day) * (1 - Math.exp(-dt / 220)); };
    let seed = null; const keep = { storms: R.storms, F: R.F, pick: this.pick, call: this.call };
    const place = (q) => {
      const [a, b, c, d] = basin.box; if (q.lat < a - 3 || q.lat > b + 3 || q.lon < c - 5 || q.lon > d + 5) return toast(`Stay inside the ${basin.place || basin.name}`);
      if (!isWarmOcean(env, q.lat, q.lon) || landFraction(env, q.lat, q.lon) > 0.4) return toast('It needs warm, open ocean');
      seed = { lat: grid3(q.lat), lon: grid3(q.lon) }; const s = { ...integrate(env, seed), i: 0, letter: 'Y', name: 'Your storm', mid: 'your storm', look: 0.42, cast: Math.floor(draw(seed, 81) * 997), size: sizeOf(seed, basin.key) }; if (s.track.length < 12) { seed = null; return toast('No storm can form there. Try somewhere else'); }
      stage.dress([s]);
      this.mine = s; stage.storms = this.poses(0, [s]); this.marks([s]); const p = s.track[0]; $('.spot').innerHTML = `Shear ${Math.round(p.shear)} kt (${shearWord(p.shear)}), humidity ${Math.round(p.rh)}% (${airWord(p.rh)}). The ocean here can support ${Math.round(p.mpi / 5) * 5} kt.`; const g = $('.gr'); g.disabled = false; g.textContent = 'Let it grow';
    };
    stage.onTap = place;
    const restore = () => { stage.onTap = null; Object.assign(R, { storms: keep.storms, F: keep.F }); this.pick = keep.pick; this.call = keep.call; };
    $('.bk').onclick = () => { restore(); this.reopen(); };
    $('.gr').onclick = () => {
      stage.onTap = null; R.storms = [this.mine]; R.F = [facts(this.mine)]; this.pick = 0; this.call = 0; stage.setMode('sat'); stage.wind = false; track('plant', { basin: basin.key });
      this.race({ done: () => {
        const s = this.mine, v = kt5(s.peakV); unlock(earned([s], R.F, env)); app.screen('plant'); stage.windows = []; const f = R.F[0];
        $('#panel').innerHTML = `<div class="head"><h2>${v > beat ? `${v} kt. You beat the field!` : v === beat ? `${v} kt. A dead heat.` : `${v} kt. ${beat} still stands.`}</h2><p class="sub">Your storm peaked as a ${strength(s.peakV, basin.term)}. ${esc(fate({ ...s, name: 'It', mid: 'it' }, f))}</p></div><div class="go"><button class="btn bk">Back to results</button><button class="btn primary ag">Plant another</button></div>`;
        app.settle(); this.park(s); $('.bk').onclick = () => { restore(); this.reopen(); }; $('.ag').onclick = () => { restore(); this.plant(beat); };
      } });
    };
  }
  /* Hold a lone storm at its peak, with its whole path drawn. */
  park(s) {
    const { stage } = this; stage.onTick = null; stage.view.day = s.peakHr / 24; stage.storms = this.poses(s.peakHr, [s, ...(this.R.extra || [])]); const p = stage.storms[0]; Object.assign(this.mk[0], { lat: p.lat, lon: p.lon }); this.mk[0].el.classList.remove('gone');
    stage.tracks = [{ pts: s.track, color: STORM[s.i], width: 3, ticks: true }]; stage.fly({ points: s.track.filter((_, k) => k % 12 === 0).flatMap((q) => [{ lat: q.lat + 3, lon: q.lon + 4 }, { lat: q.lat - 3, lon: q.lon - 4 }]), pad: 14, max: innerWidth < 900 ? 11 : 20 }, 1100);
  }
  /* Rebuild the debrief without scoring it a second time. */
  reopen() { const r = this.rows[this.i]; this.score -= r.total; this.useDouble = r.double; this.stage.setMode('sat'); this.stage.wind = false; this.debrief(); }

  // ---- 4. summary ------------------------------------------------------------
  async finish() {
    const { app, stage } = this, n = this.rounds.length, bonus = this.recon * RECON_PTS; this.score += bonus; this.over = true;
    const S = store.get(), key = this.basin, best = (S.best || {})[key] || 0, isBest = this.score > best, title = rankFor(this.score, n), hits = this.rows.filter((r) => r.hit).length;
    if (isBest) store.set({ best: { ...(S.best || {}), [key]: this.score } });
    track('game_complete', { score: this.score, mode: key });
    const peak = this.top ? kt5(this.top.s.peakV) : 0, D = {
      label: this.label, title, rows: this.rows, top: this.top, log: this.log, crown: 'The strongest storm of this game', big: this.score, of: `of ${maxScore(n)} points`, all: `See all ${this.log.length * 4} storm tracks`,
      line: `You picked the strongest storm in ${hits} of ${n} rounds${bonus ? `, and saved ${plural(this.recon, 'recon flight')} for ${bonus} bonus points` : ''}.${isBest && best ? ' That is a new personal best.' : best > this.score ? ` Your best is ${best}.` : ''}`,
      item: (r) => ({ k: r.hit ? 'hit' : r.near ? 'near' : 'miss', v: r.best, t: r.hit ? `You picked ${esc(r.name)}, the strongest at ${r.mine}\u00a0kt` : `You picked ${esc(r.name)} (${r.mine}\u00a0kt). ${esc(r.winner)} reached ${r.best}\u00a0kt`, p: `${r.double ? '<em>×2</em> ' : ''}${r.total}` }),
      share: () => shareGame(stage, { mode: 'season', name: this.label, big: `${this.score}`, title, sub: `${hits} of ${n} strongest storms called`, row: this.rows.map((r) => (r.hit ? '🎯' : r.near ? '🟡' : '🌀')).join(''), text: `${this.score} points, ${title}`, top: this.top }),
      again: ['Play again', () => app.play(Game.season(app, this.basin))],
    };
    summary(app, D); ranks(`season:${this.basin}`, this.score, peak);
  }
}

/* Left/right/up/down move between radios and tabs, as people expect. */
export function arrows(box) {
  if (!box) return; box.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; const b = $$('button', box), i = b.indexOf(document.activeElement); if (i < 0) return; e.preventDefault(); const t = b[(i + d + b.length) % b.length]; t.focus(); t.click(); };
}
/* The same storm again with one thing changed at a time. */
function replays(env, s) {
  const box = $('.what'); if (!box) return; const w = s._if || (s._if = whatIf(env, s)), was = kt5(s.peakV), W = (v) => `${(Math.min(185, v) / 185) * 100}%`;
  const row = (t, v) => `<li><span>${t}</span><i><u style="width:${W(kt5(v))};background:${catColor(v)}"></u><q style="left:${W(was)}"></q></i><b>${kt5(v)} kt</b></li>`;
  box.innerHTML = `<h3>What if?</h3><p class="sub">${esc(s.name)} again, with one thing changed.</p><ul>${row('As it happened', s.peakV)}${row('With calm winds aloft', Math.max(w.calm, s.peakV))}${row('In moist air all the way', Math.max(w.moist, s.peakV))}${row('If it never stirred up cold water', Math.max(w.noWake, s.peakV))}${w.alone != null && Math.abs(kt5(w.alone) - was) >= 5 ? row('With no other storms around', w.alone) : ''}</ul>`;
}
const callPos = (c) => ([0, 49, 73, 89, 104, 125, 148][c] / 165) * 100;

function percentile(c, basin, month, v) {
  const b = ((c.basins || {})[basin] || {})[month]; if (!b || !b.lmi) return null; const a = b.lmi; let p = 0;
  for (let k = 1; k < a.length; k++) { if (v >= a[k]) p = c.pcts[k]; else { p = c.pcts[k - 1] + ((c.pcts[k] - c.pcts[k - 1]) * Math.max(0, v - a[k - 1])) / Math.max(1e-6, a[k] - a[k - 1]); break; } }
  return Math.max(1, Math.min(99, Math.round(p)));
}

/* The last page of a game. D: label, title, big and of (the score), line, rows with
 * item(row) => { k, v, t, p }, top: { s } the storm to show, crown: its caption, log and
 * all for the chart of tracks, share(), again: [button text, action]. */
export function summary(app, D) {
  const { stage } = app; app.screen('summary'); $('#bar').innerHTML = ''; $('#tools').innerHTML = ''; stage.onTick = null; stage.onTap = null; stage.windows = []; stage.tracks = []; stage.setMarks([]); stage.wind = false; stage.setMode('sat');
  $('#panel').innerHTML = `<div class="scroll"><p class="sub">${D.label}</p>
    <h2 tabindex="-1">${D.title}</h2><div class="big"><b>${D.big}</b><span>${D.of}</span></div>
    <p class="line">${D.line}</p>
    ${D.log ? `<button class="btn chartb" aria-pressed="false">${icon('map')}<span>${D.all}</span></button>` : ''}
    <ol class="rows">${D.rows.map((r) => { const q = D.item(r); return `<li class="${q.k}"><span class="pic">${r.art ? portrait(stage, `${r.year}-${r.month}-${r.art.seed}`, { ...r.art, v: q.v }, 8.4) : ''}<span class="dot">${icon(q.k === 'hit' ? 'check' : q.k === 'near' ? 'aim' : 'close')}</span></span><span><b>${BASINS[r.basin].name}, ${MON[r.month]} ${r.year}</b><small>${q.t}</small></span><span class="p">${q.p}</span></li>`; }).join('')}</ol>
    <div id="ranks"></div></div>
    <div class="go"><button class="btn sg">${icon('share')}Share</button><button class="btn primary hm">${D.again[0]}</button></div>`;
  $('.sg').onclick = D.share; $('.hm').onclick = D.again[1];
  const hero = () => { stage.storms = D.top ? [{ lat: 22, lon: -50, v: D.top.s.peakV, shear: 5, dir: 0.2, seed: D.top.s.look, cast: D.top.s.cast, clock: 10, size: D.top.s.size || 1 }] : [];
    app.settle(); $('#tools').innerHTML = D.top ? `<p class="best"><b>${esc(D.top.s.name)}, ${kt5(D.top.s.peakV)} kt</b><span>${D.rows.filter((r) => D.item(r).v === kt5(D.top.s.peakV)).length > 1 ? 'Tied for the strongest storm of this game' : D.crown}</span></p>` : ''; stage.beside({ lon: -50, lat: 22 }, 2400, { half: innerWidth < 900 ? 3.6 : 4.4, turn: 0.02, fy: innerWidth < 900 ? 0.18 : 0.05, dusk: true }); };
  hero(); if ($('.chartb')) trackChart(app, D, hero); $('h2').focus({ preventScroll: true });
}

/* Every storm of the game on one map, colored by strength: the way seasons are remembered. */
function trackChart(app, D, hero) {
  const { stage } = app, b = $('.chartb'), log = D.log, all = log.flatMap((r) => r.storms), one = new Set(log.map((r) => r.basin)).size === 1; let on = false;
  b.onclick = () => {
    on = !on; b.setAttribute('aria-pressed', on); $('span', b).textContent = on ? 'Back to the strongest storm' : D.all; document.body.classList.toggle('charted', on);
    stage.goal.clouds = on ? 0.4 : 1; stage.interactive = on; stage.drift = 0; $('#tools').innerHTML = on ? `<div class="key">${CAT.map((c, i) => `<span><i style="background:${c}"></i>${['Weak', 'Storm', 'Cat 1', '2', '3', '4', '5'][i]}</span>`).join('')}</div>` : '';
    stage.tracks = on ? [...all].sort((p, q) => p.win - q.win || p.v - q.v).map((s) => ({ pts: s.pts, shade: catColor, color: '#fff', width: s.win ? 3.4 : 1.8, alpha: s.win ? 1 : 0.72 })) : [];
    stage.setMarks(on ? all.filter((s) => s.win).sort((p, q) => q.v - p.v).map((s) => { const e = el(`<span class="part tag"><i></i><b>${esc(s.name)} ${s.v}</b></span>`); return { el: e, name: $('b', e), tag: true, lat: s.at.lat, lon: s.at.lon }; }) : []);
    if (!on) return hero();
    stage.storms = []; stage.sunGoal = SUN; stage.goal.night = 0; app.settle();
    if (one) {   // frame the busy part of the season, not the one track that ran to Greenland
      const P = all.flatMap((s) => s.pts.filter((p, k) => k % 12 === 0 && p.v >= 34)), ref = log[0].storms[0].at.lon, x = P.map((p) => ((((p.lon - ref) % 360) + 540) % 360) - 180).sort((p, q) => p - q), y = P.map((p) => p.lat).sort((p, q) => p - q), at = (a, f) => a[Math.round((a.length - 1) * f)];
      stage.fly({ points: [[0.02, 0.02], [0.02, 0.94], [0.98, 0.02], [0.98, 0.94]].map(([a, b]) => ({ lon: ref + at(x, a), lat: at(y, b) })).concat(all.filter((s) => s.win).map((s) => s.at)), pad: innerWidth < 900 ? 30 : 60, min: 3, max: 16, floor: at(y, 0) - 6, sag: 0.4 }, 2200);
    }
    else { stage.fly({ globe: 0.96, lat: 18, lon: D.top ? D.top.s.track[D.top.s.peakHr].lon : BASINS[log[0].basin].view[0] }, 2200); stage.drift = -5; }
  };
}

/* Post a score and show where it stands. */
export async function ranks(key, score, peak, unit = '') {
  if (!board.available()) return; const id = await board.submit(key, score, peak), r = await board.rank(key, score), box = $('#ranks'); if (!box || !r) return;
  const rows = await board.top(key);
  const list = (a) => (a.length ? `<ol class="lb">${a.map((x) => `<li><span>${esc(x.name)}</span><b>${Number(x.points)}${unit}</b></li>`).join('')}</ol>` : '');
  box.innerHTML = `<h3>${r.total > 1 ? `You are ${r.rank} of ${r.total} forecasters${key.startsWith('daily') ? ' today' : ''}` : 'First forecast on the board'}</h3><div class="lbw">${list(rows)}</div>${id != null ? '<form class="nmf"><label for="nm">Add your name (optional)</label><div><input id="nm" maxlength="12" autocomplete="nickname" spellcheck="false"><button class="btn">Save</button></div><p role="alert"></p></form>' : ''}`;
  const f = $('.nmf', box); if (f) f.onsubmit = async (e) => { e.preventDefault(); const p = $('p', f); try { await board.claim(id, $('#nm').value); f.remove(); $('.lbw', box).innerHTML = list(await board.top(key)); } catch (x) { p.textContent = x.message; } };
}
