/* leaderboard.js — optional global board on Supabase (PostgREST).
 *
 * Talks to the v2 table `forecasts` (supabase_v2.sql), because its season
 * points, and the new model's ACE, are not comparable with the totals the original `scores`
 * table holds. Daily boards rank ACE to the nearest whole number. If the
 * project is not configured, or the table does not exist yet, every call
 * resolves to "nothing" and the game simply keeps scores on the device.
 */
const cfg = window.SEEDSTORM_SUPABASE || {};
const local = ['localhost', '127.0.0.1', ''].includes(location.hostname);
let ok = !!(cfg.url && cfg.anonKey) && !local;
const BASE = ok ? `${cfg.url.replace(/\/+$/, '')}/rest/v1/forecasts` : '';
const H = (x) => ({ apikey: cfg.anonKey, Authorization: `Bearer ${cfg.anonKey}`, ...x });

async function call(url, opt) {
  if (!ok) return null;
  try { const r = await fetch(BASE + url, opt); if (r.status === 404) ok = false; return r; } catch { return null; }
}

/* Friendly pre-check only. The database trigger is the real gate. */
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'i' };
const BAD = ['fuck', 'shit', 'bitch', 'cunt', 'asshole', 'dick', 'pussy', 'bastard', 'slut', 'whore', 'cock', 'twat', 'wank', 'bollock', 'prick', 'douche', 'jizz', 'cum', 'penis', 'vagina', 'boner', 'dildo', 'porn', 'rape', 'molest', 'nazi', 'hitler', 'nigger', 'nigga', 'faggot', 'fag', 'retard', 'spic', 'chink', 'kike', 'wetback', 'coon', 'tranny', 'kkk', 'sex', 'anal', 'orgy'];
export function nameError(name) {
  name = (name || '').trim();
  if (name.length < 3 || name.length > 12) return 'Use 3 to 12 characters.';
  if (!/^[A-Za-z0-9 _'-]+$/.test(name)) return "Use letters, numbers, spaces, _ - ' only.";
  const a = [...name.toLowerCase()].map((c) => LEET[c] || c).join('').replace(/[^a-z]/g, ''), b = a.replace(/(.)\1+/g, '$1');
  return BAD.some((w) => a.includes(w) || b.includes(w)) ? 'Please choose a different name.' : null;
}

/* board: 'daily:2026-12-22' or 'season:atl' */
export async function submit(board, points, best) {
  const r = await call('', { method: 'POST', headers: H({ 'Content-Type': 'application/json', Prefer: 'return=representation' }), body: JSON.stringify({ board, points: Math.round(points), best_peak_kt: Math.round(best) }) });
  if (!r || !r.ok) return null; const [row] = await r.json(); return row && row.id;
}
async function count(q) { const r = await call(`?${q}&select=id&limit=1`, { headers: H({ Prefer: 'count=exact' }) }); return r && r.ok ? parseInt((r.headers.get('content-range') || '*/0').split('/')[1], 10) || 0 : 0; }
export async function rank(board, points) {
  const b = `board=eq.${encodeURIComponent(board)}`, [n, up] = await Promise.all([count(b), count(`${b}&points=gt.${Math.round(points)}`)]);
  return n ? { rank: up + 1, total: n } : null;
}
export async function top(board, n = 10) {
  const r = await call(`?board=eq.${encodeURIComponent(board)}&name=not.is.null&select=name,points,best_peak_kt&order=points.desc,created_at.asc&limit=${n}`, { headers: H() });
  return r && r.ok ? r.json() : [];
}
export async function claim(id, name) {
  const e = nameError(name); if (e) throw new Error(e);
  const r = await call(`?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: H({ 'Content-Type': 'application/json', Prefer: 'return=representation' }), body: JSON.stringify({ name: name.trim() }) });
  if (!r || !r.ok) throw new Error(r && r.status === 400 ? 'Please choose a different name.' : 'Could not save. Try again in a moment.');
}
export const available = () => ok;
