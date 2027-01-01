/* pick_daily.mjs — chooses the days the daily is played on. Writes js/days.js.
 *
 *   node migrate/pick_daily.mjs          (about a minute on four cores)
 *
 * In an average year one corner of each ocean makes the longest-lived storms, so
 * on a random day a player who has learned that corner beats one who reads the maps.
 * This script grows a storm from every spot on 1,620 real dates (30 years, August to
 * October, six start days a month) and keeps the days when
 *   - a storm could make at least 30 ACE somewhere,
 *   - the usual spot (the one that makes the most on average that month) gets under
 *     three quarters of the best, but lives long enough to be worth racing, and
 *   - someone choosing from the weather of the next five days beats the usual spot.
 * It then thins the list, always dropping the day that most helps whichever single
 * spot does best on what is left. Run it again after any change to the model.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), OCEANS = ['atl', 'epac', 'wpac'], MONTHS = [8, 9, 10], STARTS = [0, 3, 6, 9, 12, 15];
globalThis.window = globalThis; globalThis.SEEDSTORM_DATA = { base: '/data' }; globalThis.fetch = async (u) => new Response(await readFile(ROOT + String(u).split('?')[0]));
const { WATERS, STEP, barred, plant, tenth } = await import('../js/sim/survey.js');
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

if (process.argv[2] === 'grow') {
  /* One ocean and month, in its own process: ACE from every spot on every date. */
  const key = process.argv[3], month = +process.argv[4], { loadMonth } = await import('../js/sim/era5.js'), { drift } = await import('../js/sim/model.js'), { airAt } = await import('../js/sim/era5.js');
  const [s, n, w, e] = WATERS[key], grid = [], days = []; for (let lat = s; lat <= n; lat += STEP) for (let lon = w; lon <= e; lon += STEP) grid.push([lat, lon]);
  for (let year = 1991; year <= 2020; year++) {
    const env = await loadMonth(year, month); env.basin = key; env.atlantic = key === 'atl';
    for (const start of STARTS) if (start <= env.nDays - 15) {
      env.start = start; const ace = [], cost = [];
      for (const [lat, lon] of grid) {
        const r = barred(env, key, lat, lon) ? null : plant(env, lat, lon); ace.push(r ? tenth(r.ace) : -1);
        // How a careful reader might rate it: shear, dry air and weak ocean along the next five days of its path.
        if (!r) { cost.push(Infinity); continue; }
        const P = r.track.slice(0, 121).filter((_, h) => h % 12 === 0), bad = (p) => p.shear * 1.6 + (80 - Math.min(80, p.rh)) * 1.1 + (165 - p.mpi) * 0.9 + p.lf * 200; cost.push(mean(P.map(bad)) + Math.max(0, 121 - r.track.length) * 1.5);
      }
      days.push({ year, month, start, ace, read: ace[cost.indexOf(Math.min(...cost))] });
    }
  }
  process.send({ grid, days }, () => process.exit(0));
} else {
  const jobs = OCEANS.flatMap((k) => MONTHS.map((m) => [k, m])), got = {}; let next = 0;
  await Promise.all(Array.from({ length: Math.min(jobs.length, availableParallelism()) }, async () => {
    while (next < jobs.length) { const [k, m] = jobs[next++]; got[k + m] = await new Promise((ok, no) => { const c = fork(fileURLToPath(import.meta.url), ['grow', k, m], { serialization: 'advanced' }); c.once('message', ok); c.once('error', no); c.once('exit', (x) => x && no(new Error(`${k} ${m} failed`))); }); }
  }));
  const { rng, hash } = await import('../js/sim/deal.js'), SIZE = { atl: 181, epac: 179, wpac: 173 }, rival = {}, list = {};   // primes, so the same three days never meet twice
  for (const key of OCEANS) {
    const grid = got[key + 8].grid, all = []; rival[key] = {};
    for (const m of MONTHS) {
      const D = got[key + m].days, sum = grid.map((_, i) => mean(D.map((d) => Math.max(0, d.ace[i])))), u = sum.indexOf(Math.max(...sum)); rival[key][m] = grid[u];
      for (const d of D) { d.best = Math.max(...d.ace); d.usual = Math.max(0, d.ace[u]); d.share = d.ace.map((a) => Math.max(0, a) / d.best); all.push(d); }
    }
    const fixed = (D) => { const t = grid.map((_, i) => mean(D.map((d) => d.share[i]))), m = Math.max(...t); return { m, i: t.indexOf(m) }; };
    let keep = all.filter((d) => d.best >= 30 && d.usual >= 1 && d.usual < 0.75 * d.best && d.read > d.usual); const fit = keep.length;
    while (keep.length > SIZE[key]) {
      const worst = MONTHS.map((m) => keep.filter((d) => d.month === m)).filter((D) => D.length > 45).map((D) => ({ D, ...fixed(D) })).sort((a, b) => b.m - a.m)[0], drop = worst.D.reduce((a, b) => (b.share[worst.i] > a.share[worst.i] ? b : a));
      keep = keep.filter((d) => d !== drop);
    }
    // Shuffle, keeping days from the same month of the same year well apart.
    const r = rng(hash(`daily-${key}`)), order = []; let left = [...keep].map((d) => [r(), d]).sort((a, b) => a[0] - b[0]).map((q) => q[1]);
    while (left.length) { const recent = order.slice(-25), d = left.find((x) => !recent.some((y) => y.year === x.year && y.month === x.month)) || left[0]; order.push(d); left = left.filter((x) => x !== d); }
    list[key] = order.map((d) => `${String(d.year).slice(2)}${String(d.month).padStart(2, '0')}${String(d.start + 1).padStart(2, '0')}`);
    const pc = (D, f) => `${Math.round(100 * mean(D.map((d) => f(d) / d.best)))}%`, line = (t, D) => console.log(`  ${t.padEnd(8)} ${String(D.length).padStart(3)} days | share of the best ACE: usual spot ${pc(D, (d) => d.usual)}, best single spot ${Math.round(100 * fixed(D).m)}%, five-day reader ${pc(D, (d) => d.read)}, random ${pc(D, (d) => mean(d.ace.filter((a) => a >= 0)))} | reader beats usual ${Math.round(100 * mean(D.map((d) => +(d.read > d.usual))))}% | median ACE best ${D.map((d) => d.best).sort((a, b) => a - b)[D.length >> 1]} usual ${D.map((d) => d.usual).sort((a, b) => a - b)[D.length >> 1]} reader ${D.map((d) => d.read).sort((a, b) => a - b)[D.length >> 1]}`);
    console.log(`${key}: usual spot ${JSON.stringify(rival[key])}, ${fit} days fit`); line('all', all); line('chosen', keep);
  }
  await writeFile(`${ROOT}js/days.js`, `/* Made by migrate/pick_daily.mjs. Do not edit by hand.
 *
 * RIVAL: the spot, [lat, lon], that makes the most ACE in an average August, September
 * or October. DAYS: real dates, yymmdd, on which that spot falls short. */
export const RIVAL = ${JSON.stringify(rival)};
export const DAYS = {
${OCEANS.map((k) => `  ${k}: '${list[k].join(' ')}',`).join('\n')}
};
`);
  console.log('wrote js/days.js');
}
