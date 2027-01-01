/* score.js — points, ranks, streaks, and the daily schedule. */
import { kt5, catIndex } from './sim/model.js';
import { hash, rng, christen } from './sim/deal.js';
import { DAYS } from './days.js';
import { pad2 } from './sim/era5.js';

export const PICK = 100, CALL = 50, NEAR = 25, RECON = 3, RECON_PTS = 15;

/* Winds are compared at 5 kt, the precision real best-track data uses, so a
 * photo finish counts for both storms. */
export function scoreRound(storms, pick, call, double) {
  const pk = storms.map((s) => kt5(s.peakV)), best = Math.max(...pk), mine = pk[pick], hit = mine === best;
  const pts = hit ? PICK : Math.round((60 * Math.max(0, (mine - 35) / Math.max(5, best - 35)) ** 1.5) / 5) * 5;
  const off = Math.abs(catIndex(mine) - call), callPts = off === 0 ? CALL : off === 1 ? NEAR : 0;
  return { hit, pts, off, callPts, double, total: (pts + callPts) * (double ? 2 : 1), best, mine, winner: hit ? pick : pk.indexOf(best), tied: pk.filter((v) => v === best).length > 1 };
}
export const maxScore = (rounds, recon = RECON) => rounds * (PICK + CALL) + (PICK + CALL) + recon * RECON_PTS;
const RANKS = [[0.82, 'Hurricane Specialist'], [0.66, 'Lead Forecaster'], [0.5, 'Forecaster'], [0.32, 'Trainee Forecaster'], [0, 'Storm Watcher']];
export const rankFor = (score, rounds) => RANKS.find(([k]) => score / maxScore(rounds) >= k)[1];

export const todayUTC = (d = new Date()) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
export const yesterday = (s) => todayUTC(new Date(Date.parse(s) - 864e5));
/* Same three dates for everyone on a UTC day, one each for the Atlantic, East Pacific
 * and West Pacific. The lists differ in length, so the trio does not come round again. */
export function dailyRounds(date) {
  const n = Math.round(Date.parse(date) / 864e5), names = christen(rng(hash(`names-${date}`)), 3, null, 'R');
  return ['atl', 'epac', 'wpac'].map((basin, i) => { const D = DAYS[basin].split(' '), d = D[n % D.length], yy = +d.slice(0, 2); return { basin, year: yy + (yy > 50 ? 1900 : 2000), month: +d.slice(2, 4), start: +d.slice(4) - 1, name: names[i] }; });
}
