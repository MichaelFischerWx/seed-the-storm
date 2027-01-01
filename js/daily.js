/* daily.js — the daily: plant one storm in each of three oceans, anywhere you like.
 *
 * Everyone gets the same three real dates. Your storm races a rival that always starts at
 * the spot that does best in an average year, and then the map shows what a storm from
 * every other spot would have made. The score is ACE, added up over the three. */
import { loadMonth, airAt, bilinear } from './sim/era5.js';
import { drift, headingAt, landFraction, kt5, catIndex, draw, MS_KT } from './sim/model.js';
import { BASINS, MONTHS, MON, sizeOf } from './sim/deal.js';
import { WATERS, STEP, barred, plant, survey, tenth } from './sim/survey.js';
import { facts, fate, strength, whyWinner, lived } from './sim/story.js';
import { RIVAL } from './days.js';
import { dailyRounds, todayUTC, yesterday } from './score.js';
import { Game, summary, ranks } from './game.js';
import { reducedMotion } from './stage.js';
import { unlock, earned, noteCard } from './notes.js';
import { shareGame, shareStorm } from './share.js';
import { $, $$, el, esc, icon, STORM, favor, shearColor, aceColor, gradient, compass, store, toast, cue, track } from './ui/kit.js';

const ACE = (x) => x.toFixed(1), sum = (rows) => tenth(rows.reduce((s, r) => s + r.ace, 0)), MINE = 0, FOE = 2, TOP = 4;   // places in the list of storm colors
/* The most ACE this player has had in a daily, the first version's included. */
export const bestAce = () => { let old = 0; try { old = parseFloat(localStorage.getItem('seedstorm_daily_best')) || 0; } catch { /* private mode */ } return Math.max((store.get().best || {}).ace || 0, old); };
/* ACE so far at each hour of a storm's life, so the race can count it up. */
const tally = (s) => { let a = 0; return s.track.map((p, h) => (a += h % 6 === 0 && p.v >= 34 ? (p.v * p.v) / 1e4 : 0)); };

export class Daily extends Game {
  constructor(app, practice = false) { super(app); this.mode = 'daily'; this.date = todayUTC(); this.practice = practice; this.rounds = dailyRounds(this.date); }
  get label() { return 'Daily'; }
  get unit() { return 'ACE'; }
  get total() { return ACE(sum(this.rows)); }

  start() {
    // Carry on where the player left off: finished oceans stay finished, and a planted storm stays planted.
    const run = !this.practice && store.get().run, back = run && run.date === this.date ? run : null;
    this.rows = back ? back.rows : []; this.locked = back ? back.seed : null; this.i = this.rows.length; this.log = []; track('daily_start', { date: this.date, practice: this.practice, resumed: !!back });
    if (this.i >= this.rounds.length) this.finish(); else this.round();
  }
  save(seed = null) { if (!this.practice) store.set({ run: { date: this.date, rows: this.rows, seed } }); }

  prepare(i, onProgress) {
    const spec = this.rounds[i], key = spec.basin; this.prep = this.prep || {};
    if (!this.prep[i]) {
      const job = { cb: onProgress }; this.prep[i] = job;
      job.p = loadMonth(spec.year, spec.month, (k) => job.cb && job.cb(k)).then(async (env) => {
        env.basin = key; env.atlantic = key === 'atl'; env.start = spec.start;
        const rival = this.storm(env, key, { lat: RIVAL[key][spec.month][0], lon: RIVAL[key][spec.month][1] }, { i: FOE, letter: 'R', name: 'The rival', mid: 'the rival' }); await this.stage.dress([rival]);
        return { env, storms: [rival], F: [facts(rival)], rival, field: survey(env, key), basin: BASINS[key], date: new Date(Date.UTC(spec.year, spec.month - 1, spec.start + 1)) };
      });
      job.p.catch(() => { delete this.prep[i]; });
    }
    this.prep[i].cb = onProgress || this.prep[i].cb; return this.prep[i].p;
  }
  /* A storm grown alone from one spot and dressed for the map, or null. */
  storm(env, key, at, who) { const s = plant(env, at.lat, at.lon); return s && { ...s, ace: tenth(s.ace), look: draw(s.seed, 80), cast: Math.floor(draw(s.seed, 81) * 997), size: sizeOf(s.seed, key), sum: tally(s), ...who }; }
  get me() { const n = this.rounds[this.i].name; return { i: MINE, letter: n[0], name: n, mid: n }; }

  /* The whole of an ocean's planting waters in the frame. */
  view(key) { const [s, n, w, e] = WATERS[key]; return { points: [[s - 3, w], [s - 3, e], [n + 1, w], [n + 1, e]].map(([lat, lon]) => ({ lat, lon })), pad: innerWidth < 900 ? 16 : 26, min: 3, max: 24, floor: s - 14, sag: 0.5 }; }
  open() { if (!this.locked) return this.site(); this.R.storms = [this.storm(this.R.env, this.R.basin.key, this.locked, this.me), this.R.rival]; this.go(); }

  // ---- 1. choose a spot ------------------------------------------------------
  site() {
    const { app, stage, R } = this, { env, basin, rival, field } = R, key = basin.key, n = this.me.name; app.screen('plant'); stage.globe.land(key); this.bar(); this.pick = -1; this.dayTo = 0; stage.view.day = 0;
    const row = (s, i, name) => `<div class="storm" data-i="${i}" style="--c:${STORM[s.i]}"><span class="who"><span class="badge">${s.letter}</span><b>${esc(name)}</b></span>${'<span class="m"><i hidden></i><span>–</span></span>'.repeat(4)}</div>`;
    $('#panel').innerHTML = `<div class="head"><h2 tabindex="-1">Plant a storm in the ${basin.name}</h2><p class="sub"><span id="stamp"></span>. Strong, long-lived storms earn the most ACE. Your rival starts where storms do best in an average ${MONTHS[env.month]}.</p></div>
      <div class="storms duel"><div class="cols" aria-hidden="true"><span class="when">Today</span><span>Shear<small>kt</small></span><span>Humidity<small>%</small></span><span>Ocean limit<small>kt</small></span><span>Moving<small>kt</small></span></div>${row(this.me, 0, n)}${row(rival, 1, innerWidth < 380 ? 'Rival' : 'The rival')}</div>
      <div class="go"><button class="btn primary gr" disabled>Tap the map to plant ${esc(n)}</button></div>`;
    this.stamp(R.date); this.tools({ outlook: true }); stage.setMode('shear'); stage.wind = true; this.paintTools(); stage.zone = { box: WATERS[key] }; stage.interactive = true; app.settle();
    const small = innerWidth < 900, wide = () => { stage.fly(this.view(key), 900); all.hidden = true; }, all = el(`<button class="btn whole" hidden>${icon('map')}Whole ocean</button>`); all.onclick = wide; $('#frame').append(all); wide();
    const WEEK = 168, paths = [null, drift(env, rival.seed, WEEK)]; let mine = null, shown = '';
    // What each storm would meet on its way: the numbers follow the look-ahead day.
    const read = () => {
      const hr = Math.round(stage.view.day * 24), id = `${hr}|${mine ? `${mine.seed.lat},${mine.seed.lon}` : ''}`; if (id === shown) return; shown = id; $('.when').textContent = this.dayTo ? `In ${this.dayTo} day${this.dayTo > 1 ? 's' : ''}` : 'Today';
      paths.forEach((P, i) => {
        if (!P) return; const c = $$('.m', $(`.storm[data-i="${i}"]`)), p = P[Math.min(hr, P.length - 1)], d = env.start + hr / 24, a = airAt(env, d, p.lat, p.lon), sh = Math.hypot(a.su, a.sv) * MS_KT, mpi = bilinear(env.mpi.values, env.mpi.grid, p.lat, p.lon), h = headingAt(env, d, p.lat, p.lon), dry = landFraction(env, p.lat, p.lon) > 0.5, off = hr > P.length + 5;
        const put = (k, v, col) => { $('span', c[k]).textContent = v; const i = $('i', c[k]); i.hidden = !col; i.style.background = col || ''; };
        if (off) return [0, 1, 2, 3].forEach((k) => put(k, 'gone'));
        put(0, Math.round(sh), favor.shear(sh)); put(1, Math.round(a.rh), favor.rh(a.rh)); put(2, dry ? 'land' : mpi > 0 ? Math.round(mpi / 5) * 5 : '–', dry ? '#c9a46a' : mpi > 0 ? favor.mpi(mpi) : ''); put(3, h ? `${compass(h.dir)} ${Math.round(h.kt)}` : '–');
      });
    };
    const lines = () => { stage.tracks = [{ pts: paths[1], color: STORM[FOE], width: 2, alpha: 0.75, dash: [6, 6] }, ...(paths[0] ? [{ pts: paths[0], color: STORM[MINE], width: 3, ticks: true, labels: true }] : [])]; };
    const place = (q) => {
      const why = barred(env, key, q.lat, q.lon); if (why) return toast(why);
      const m = this.storm(env, key, q, this.me); if (!m) return toast('No storm can form there. Try somewhere else');
      mine = this.mine = m; paths[0] = drift(env, m.seed, WEEK); stage.dress([m]); this.marks([m, rival]); lines(); read(); const g = $('.gr'); g.disabled = false; g.textContent = `Grow ${n} here`;
      // A phone moves in on the storm and its path, close enough to place it with a finger.
      if (small && all.hidden && !stage.free) { all.hidden = false; stage.fly({ points: paths[0].filter((_, h) => h % 24 === 0).flatMap((p) => [{ lat: p.lat + 4, lon: p.lon + 5 }, { lat: p.lat - 4, lon: p.lon - 5 }]), pad: 20, min: 7, max: 9.5 }, 900); }
      if (!this.told) { this.told = true; cue('The line is where the winds will carry it', 'Look ahead to see the weather it will meet'); clearTimeout(this.tip); this.tip = setTimeout(() => { const c = $('.cue'); if (c && document.body.dataset.screen === 'plant') c.classList.remove('on'); }, 5200); }
    };
    this.marks([rival]); lines(); stage.onTap = place;
    // Arrow keys move the storm too, half a degree at a time.
    this.keys = (ev) => { if (app.game !== this || !$('.duel')) return removeEventListener('keydown', this.keys); const d = { ArrowUp: [0.5, 0], ArrowDown: [-0.5, 0], ArrowLeft: [0, -0.5], ArrowRight: [0, 0.5] }[ev.key]; if (!d || ev.target.matches('input, [role=radio]')) return; ev.preventDefault(); const a = mine ? mine.seed : { lat: rival.seed.lat + 4, lon: rival.seed.lon + (key === 'wpac' ? -12 : key === 'atl' ? -12 : 12) }; place({ lat: a.lat + d[0], lon: a.lon + d[1] }); $('#live').textContent = mine ? `${n} at ${mine.seed.lat.toFixed(1)} north, ${Math.abs(mine.seed.lon).toFixed(1)} ${mine.seed.lon < 0 ? 'west' : 'east'}. ${$('.storm').innerText.replace(/\s+/g, ' ')}` : ''; };
    addEventListener('keydown', this.keys);
    stage.onTick = (dt) => {
      stage.view.day += (this.dayTo - stage.view.day) * (1 - Math.exp(-dt / 220)); if (Math.abs(this.dayTo - stage.view.day) < 0.004) stage.view.day = this.dayTo; read(); if (!stage.trip) field.step(1);   // the answer map fills in while the player thinks
      const S = mine ? [mine, rival] : [rival], P = mine ? paths : [paths[1]], hr = stage.view.day * 24;
      stage.storms = this.poses(0, S).map((p, i) => { const k = Math.min(P[i].length - 1, Math.floor(hr)), a = P[i][k], b = P[i][Math.min(P[i].length - 1, k + 1)], f = Math.min(1, hr - k); return { ...p, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, life: hr > P[i].length + 5 ? 0 : p.life }; });
      stage.storms.forEach((p, i) => { if (this.mk[i]) { this.mk[i].lat = p.lat; this.mk[i].lon = p.lon; } });
    };
    $('.gr').onclick = () => { this.locked = mine.seed; this.save(mine.seed); track('plant', { basin: key, daily: true }); R.storms = [mine, rival]; this.go(); };
    $('h2').focus({ preventScroll: true });
  }

  // ---- 2. the race -----------------------------------------------------------
  go() {
    const { R } = this; removeEventListener('keydown', this.keys); R.F = R.storms.map(facts); this.pick = 0; this.call = 0; this.mine = R.storms[0];
    this.race({ you: 'You', whole: true, sum: (i, hr) => { const a = R.storms[i].sum; return a[Math.min(a.length - 1, Math.floor(hr))]; }, each: () => R.field.step(3) });
  }
  /* A hurricane earns a look from beside it before the map gives its answer. */
  reveal() {
    const { R, mine } = this; this.score1(); if (mine.peakV < 62.5) return this.answer();
    const both = R.storms; R.storms = [mine]; super.reveal(() => { R.storms = both; this.answer(); });
  }

  /* Write this ocean down. The best spot is only known once the whole map has been grown. */
  score1() {
    const { R, mine } = this, { rival, env, basin, field } = R; while (!field.done) field.step(50);
    const b = field.best, win = b && b.ace > mine.ace ? b : null, n = field.spots.length, t = mine.track[mine.peakHr];
    R.top = win && this.storm(env, basin.key, win, { i: TOP, letter: '★', name: 'The best storm', mid: 'the best storm', tag: 'Best spot' });
    R.beat = Math.round((100 * field.spots.filter((p) => p.ace < mine.ace).length) / n);
    this.rows[this.i] = { basin: basin.key, month: env.month, year: env.year, name: mine.name, ace: mine.ace, v: kt5(mine.peakV), foe: rival.ace, hit: mine.ace > rival.ace, best: win ? win.ace : mine.ace, beat: R.beat, art: { seed: mine.look, cast: mine.cast, size: mine.size, shear: Math.round(t.shear) } };
    const all = [mine, rival, R.top].filter(Boolean); R.notes = unlock([...(mine.ace > rival.ace ? ['skill'] : []), ...earned(all, all.map(facts), env)], 2);
    this.locked = null; this.save(); this.log[this.i] = { basin: basin.key, storms: [{ pts: mine.track, name: mine.name, v: kt5(mine.peakV), at: t, win: true }] };
  }

  // ---- 3. the answer: every spot on the map ------------------------------------
  answer(again = false) {
    const { app, stage, R, mine } = this, { rival, top, field, basin } = R, all = [mine, rival, top].filter(Boolean), gap = tenth(mine.ace - rival.ace), most = Math.max(mine.ace, field.best ? field.best.ace : 0, 1);
    app.screen('plant'); this.bar(); stage.windows = []; stage.storms = []; stage.interactive = true; stage.free = false; stage.setMode('sat'); stage.wind = false; stage.goal.clouds = 0.5; stage.view.day = 0; this.dayTo = 0;
    const last = this.i === this.rounds.length - 1, head = !top ? `Nothing on the map beat ${mine.name}` : gap > 0 ? `${mine.name} beat the rival by ${ACE(gap)}` : gap < 0 ? `The rival beat ${mine.name} by ${ACE(-gap)}` : `${mine.name} tied the rival`;
    $('#panel').innerHTML = `<div class="head"><h2 tabindex="-1">${esc(head)}</h2><p class="sub">${top ? `${mine.name} did better than ${R.beat}% of the ${field.spots.length} spots on the map.` : `We tried ${field.spots.length} spots, and yours was better than all of them.`} Tap any dot to see its storm.</p></div>
      <div class="aces" role="group" aria-label="ACE">${all.map((s, k) => `<button data-k="${k}" style="--c:${STORM[s.i]}"><span class="badge">${s.letter}</span><span class="nm">${s === mine ? `${esc(mine.name)}<em>You</em>` : s === rival ? 'The rival' : 'The best spot'}</span><span class="bar"><i style="width:${(100 * s.ace) / most}%"></i></span><b>${ACE(s.ace)}</b></button>`).join('')}</div>
      <div class="go"><button class="btn why"><span>See what happened${R.notes.length ? '<small>New field note inside</small>' : ''}</span></button><button class="btn primary nx">${last ? 'See your total' : 'Next ocean'}</button></div>`;
    stage.dots = { step: STEP, shown: again || reducedMotion() ? 9999 : 0, list: field.spots.map((p) => ({ lat: p.lat, lon: p.lon, k: p.ace / most, color: aceColor(p.ace / most) })).sort((a, b) => b.lon - a.lon || a.lat - b.lat) }; const dots = stage.dots;
    this.tools({ outlook: true, extra: ['ace', 'ACE map', 'ACE', `<b>ACE made by a storm that starts here</b><i style="background:${gradient(aceColor, 0, 1)}"></i><span><em>0</em><em><span class="sm">ACE by starting point</span></em><em>${Math.round(most)}</em></span>`, (on) => { stage.dots = on ? dots : null; stage.goal.clouds = on ? 0.5 : 1; }] });
    app.settle(); this.marks(all); this.mk.forEach((m) => { m.el.onclick = () => show(m.i); });
    stage.fly(this.view(basin.key), 900); stage.far = 1.6;
    let pin = null; const draw1 = (sel) => { stage.tracks = [...all.map((q, k) => ({ pts: q.track, color: STORM[q.i], width: k === sel ? 3.5 : 2, alpha: sel < 0 || k === sel ? 0.95 : 0.4, ticks: k === sel })), ...(pin ? [{ pts: pin.track, color: '#fff', width: 3, ticks: true }] : [])].sort((a, b) => a.width - b.width); };
    const show = (k) => { pin = null; stage.setMarks(this.mk); $$('.aces button').forEach((b, j) => b.setAttribute('aria-pressed', j === k)); draw1(k); };
    $$('.aces button').forEach((b) => { b.onclick = () => show(+b.dataset.k); });
    stage.onTap = (q) => {
      let near = null, d = 1.3; for (const p of field.spots) { const x = Math.hypot(p.lat - q.lat, p.lon - q.lon); if (x < d) { d = x; near = p; } } if (!near) return; const g = plant(R.env, near.lat, near.lon); if (!g) return toast('No storm could form there');
      pin = g; $$('.aces button').forEach((b) => b.setAttribute('aria-pressed', false)); draw1(9); const t = el(`<span class="part tag ace"><i></i><b>${ACE(near.ace)} ACE, ${kt5(g.peakV)} kt</b></span>`); stage.setMarks([{ el: t, name: $('b', t), tag: true, loud: true, lat: near.lat, lon: near.lon }, ...this.mk]);
    };
    draw1(-1); stage.onTick = (dt) => {
      if (top) { const a = stage.px(rival.seed.lat, rival.seed.lon), b = stage.px(top.seed.lat, top.seed.lon); this.mk[2].far = Math.hypot(a.x - b.x, a.y - b.y) < 30 ? 2 : 0; }   // two badges on one spot: the star steps back
       stage.view.day += (this.dayTo - stage.view.day) * (1 - Math.exp(-dt / 220)); if (dots.shown < 9999) { dots.shown += dt * (dots.list.length / 1500); if (dots.shown > dots.list.length + 60) dots.shown = 9999; } };
    $('.why').onclick = () => this.detail(); $('.nx').onclick = () => { if (last) this.finish(); else { this.i++; this.round(); } };
    $('h2').focus({ preventScroll: true }); $('#live').textContent = `${head}. ${ACE(mine.ace)} ACE.`;
  }

  // ---- why it went that way ----------------------------------------------------
  detail() {
    const { app, stage, R, mine } = this, { rival, top, basin, env } = R, all = [mine, rival, top].filter(Boolean), F = all.map(facts), best = top || mine, term = basin.term, fresh = R.notes; app.screen('debrief'); this.bar();
    $('#panel').innerHTML = `<div class="hero"><div class="win"></div><div class="cap"><div class="who"></div><div class="kt"><b></b><small>kt</small></div><div class="ct"></div><div class="src"></div></div></div><div class="scroll">
      <div class="top"><h2 tabindex="-1">${top ? 'What the best spot had' : `How ${esc(mine.name)} did it`}</h2><p class="reason">${esc(`${best.name} made ${ACE(best.ace)} ACE, with ${lived(best, term)}. ${(top ? [mine, rival] : [rival]).map((s) => `${s === mine ? mine.name : 'The rival'} managed ${lived(s, term)}`).join('. ')}.`)}</p></div>
      <div class="pickers n${all.length}" role="tablist" aria-label="Storm to inspect">${all.map((s, i) => `<button role="tab" data-i="${i}" style="--c:${STORM[s.i]}"${s === mine ? ' class="mine"' : ''}><span class="badge">${s.letter}</span><b>${ACE(s.ace)}</b><em>${s === mine ? 'You' : s === rival ? 'Rival' : 'Best spot'}</em></button>`).join('')}</div>
      <div class="chart"></div>
      <div class="why"><h3>Why ${top ? 'there' : esc(mine.name)}?</h3><p>${esc(all.length > 2 ? whyWinner(best, all) : '')} ${esc(fate(best, F[all.indexOf(best)]))}</p>${top ? `<h3>What happened to ${esc(mine.name)}?</h3><p>${esc(fate(mine, F[0]))} It peaked as a ${strength(mine.peakV, term)}.</p>` : ''}<h3>And the rival?</h3><p>${esc(fate(rival, F[1]))}</p></div>
      <div class="what"></div>
      ${fresh.length ? `<h3 class="nh">New field note${fresh.length > 1 ? 's' : ''}</h3>${fresh.map((n) => noteCard(stage, n, true)).join('')}` : ''}
      <details><summary>Compare the numbers</summary><table><thead><tr><th>Storm</th><th>ACE</th><th>Peak</th><th>Shear</th><th>Humidity</th><th>Ocean limit</th></tr></thead><tbody>${all.map((s, i) => `<tr><th><span class="badge" style="--c:${STORM[s.i]}">${s.letter}</span> ${s === mine ? esc(mine.name) : s === rival ? 'Rival' : 'Best'}</th><td>${ACE(s.ace)}</td><td>${kt5(s.peakV)} kt</td><td>${Math.round(F[i].upShear)} kt</td><td>${Math.round(F[i].upRh)}%</td><td>${Math.round(F[i].upMpi)} kt</td></tr>`).join('')}</tbody></table><p class="sub">Shear, humidity and ocean limit are averages from the start to each storm’s peak.</p></details></div>
      <div class="go"><button class="btn icon-btn sh" aria-label="Share this storm">${icon('share')}</button><button class="btn bk">Back to the map</button><button class="btn primary nx">${this.i === this.rounds.length - 1 ? 'See your total' : 'Next ocean'}</button></div>`;
    this.inspect(all, { sel: all.indexOf(best), pair: top ? [top, mine] : null });
    $('.sh').onclick = () => shareStorm(stage, R, all[this.sel]); $('.bk').onclick = () => { this.chart.destroy(); this.answer(true); };
    $('.nx').onclick = () => { this.chart.destroy(); if (this.i === this.rounds.length - 1) this.finish(); else { this.i++; this.round(); } }; $('h2').focus({ preventScroll: true });
  }

  // ---- 4. the total ------------------------------------------------------------
  finish() {
    const S = store.get(), ace = sum(this.rows), was = bestAce(); this.over = true;
    if (!this.practice) {
      const st = S.streak || { n: 0 }, n = st.last === yesterday(this.date) ? st.n + 1 : st.last === this.date ? st.n : 1;
      store.set({ daily: { date: this.date, ace, rows: this.rows }, run: null, streak: { last: this.date, n }, best: { ...(S.best || {}), ace: Math.max(was, ace) } });
    }
    track('daily_complete', { total_ace: ace, practice: this.practice }); this.show(!this.practice && was > 0 && ace > was);
    if (!this.practice) ranks(`daily:${this.date}`, ace, Math.max(...this.rows.map((r) => r.v)), ' ACE');
  }
  /* The summary, both after a game and when today's result is opened again. */
  show(record) {
    const { app, stage, rows } = this, ace = sum(rows), wins = rows.filter((r) => r.ace > r.foe).length, best = bestAce(), n = (store.get().streak || {}).n || 0, star = rows.reduce((a, b) => (b.v > a.v ? b : a)), SQ = (v) => ['⬜', '🟩', '🟨', '🟨', '🟧', '🟥', '🟪'][catIndex(v)];
    const title = ['The rival’s day', 'One ocean to you', 'You beat the rival', 'A clean sweep'][wins], top = { s: { name: star.name, peakV: star.v, look: star.art.seed, cast: star.art.cast, size: star.art.size } };
    summary(app, {
      label: `Daily, ${+this.date.slice(8)} ${MONTHS[+this.date.slice(5, 7)]}${this.practice ? ' (practice)' : ''}`, title, rows, top, log: this.log && this.log.filter(Boolean).length === rows.length ? this.log : null, all: 'See your three tracks', crown: 'Your strongest storm of the day', big: ACE(ace), of: 'ACE',
      line: `${wins === 3 ? 'You beat the rival in every ocean' : wins ? `You beat the rival in ${wins} of 3 oceans` : 'The rival won all three oceans'}. Its total was ${ACE(tenth(rows.reduce((s, r) => s + r.foe, 0)))}.${record ? ' This is your most ACE yet.' : this.practice || best <= ace ? '' : ` Your best day is ${ACE(best)}.`}${!this.practice && n > 1 ? ` You are on a ${n}-day streak.` : ''}`,
      item: (r) => ({ k: r.ace > r.foe ? 'hit' : r.ace === r.foe ? 'near' : 'miss', v: r.v, t: `${esc(r.name)} peaked at ${r.v}\u00a0kt. Rival ${ACE(r.foe)}, best spot ${ACE(r.best)}`, p: ACE(r.ace) }),
      share: () => shareGame(stage, { mode: 'daily', name: `daily ${this.date}`, big: ACE(ace), title: 'ACE from three storms', sub: `Beat the rival in ${wins} of ${rows.length} oceans`, row: rows.map((r) => `${BASINS[r.basin].name} ${SQ(r.v)}`).join('  '), text: `${ACE(ace)} ACE. I beat the rival in ${wins} of ${rows.length} oceans`, top }),
      again: ['Done', () => app.home()],
    });
    $('.go').insertAdjacentHTML('afterbegin', '<button class="btn again">Practice</button>'); $('.again').onclick = () => app.play(new Daily(app, true));
  }
}
