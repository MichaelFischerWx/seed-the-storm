/* share.js — links and picture cards.
 *
 * A storm link is just its recipe (basin, date, place); the model is
 * deterministic, so opening it regrows the identical storm. If other storms swung
 * it around or cooled its water, their birthplaces ride along after a '~'.
 */
import { kt5, catIndex } from './sim/model.js';
import { MONTHS, BASINS } from './sim/deal.js';
import { strength } from './sim/story.js';
import { DUSK, SUNWARD } from './stage.js';
import { $, modal, icon, toast, track } from './ui/kit.js';

const page = () => location.origin + location.pathname;
const spot = (s) => `${s.seed.lat.toFixed(3)}_${s.seed.lon.toFixed(3)}`;
export const stormLink = (R, s) => `${page()}#storm=${[R.basin.key, R.env.year, R.env.month, R.env.start + 1, spot(s)].join('_')}${s.met ? R.storms.filter((q) => q !== s).map((q) => `~${spot(q)}`).join('') : ''}`;

/* Accepts the current form and the v1 '#share=<base64 json>' storm links. */
export function readLink(hash) {
  let m = /storm=(atl|epac|wpac|nio)_(\d{4})_(\d+)_(\d+)_(-?[\d.]+)_(-?[\d.]+)((?:~-?[\d.]+_-?[\d.]+){0,4})/.exec(hash);
  if (m) return ok({ basin: m[1], year: +m[2], month: +m[3], day: +m[4], lat: +m[5], lon: +m[6], rest: m[7].split('~').slice(1).map((t) => { const [lat, lon] = t.split('_').map(Number); return { lat, lon }; }) });
  m = /share=([\w-]+)/.exec(hash); if (!m) return null;
  try { const p = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))))); return p.t === 's' ? ok({ basin: p.b, year: +p.y, month: +p.m, day: +p.d, lat: +p.la, lon: +p.lo }) : { old: true }; } catch { return { old: true }; }
}
const ok = (q) => (BASINS[q.basin] && q.month >= 6 && q.month <= 12 && q.day >= 1 && q.day <= 31 && [q, ...(q.rest || [])].every((p) => Math.abs(p.lat) <= 60 && Math.abs(p.lon) <= 180) ? q : { old: true });

/* 1200x630 card: the storm fills the frame, the words sit over open ocean. */
async function card(stage, storm, lines) {
  await document.fonts.ready;
  const c = document.createElement('canvas'); c.width = 1200; c.height = 630; const x = c.getContext('2d');
  const s = storm || { v: 130, look: 0.4 }, pose = { lat: 22, lon: -48, v: s.v, shear: 5, dir: 0.2, clock: 11, seed: s.look, cast: s.cast, size: s.size || 1 }; await stage.globe.ready([pose]).catch(() => {});
  const R = (630 / 5.2) * 57.3, sky = stage.globe.snapshot(1200, 630, { lon: -48, lat: 22, R, x: 800, y: 350, tilt: 1.08, head: SUNWARD - 0.12, near: R / 1200 }, { storms: [pose], clouds: 0.8, time: 12, day: 0, ir: 0, sun: DUSK, night: 1 }, 1);
  x.drawImage(sky, 0, 0); const g = x.createLinearGradient(0, 0, 760, 0); g.addColorStop(0, 'rgba(5,15,25,.92)'); g.addColorStop(0.55, 'rgba(5,15,25,.72)'); g.addColorStop(1, 'rgba(5,15,25,0)'); x.fillStyle = g; x.fillRect(0, 0, 1200, 630);
  const put = (t, y, size, w, col, stretch = '110%') => { x.font = `${w} ${size}px Archivo, sans-serif`; x.fontStretch = 'normal'; if ('fontStretch' in x) x.fontStretch = stretch === '110%' ? 'semi-expanded' : 'normal'; x.fillStyle = col; x.fillText(t, 64, y); };
  put('Seed the Storm', 104, 34, 700, '#fff'); lines.forEach((l) => put(l.t, l.y, l.s, l.w || 700, l.c || '#fff'));
  put('michaelfischerwx.github.io/seed-the-storm', 572, 22, 500, '#b8cbd9', 'n');
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

async function send(text, url, blob, file) {
  if (blob && navigator.canShare && window.File) {
    const f = new File([blob], file, { type: 'image/png' });
    if (navigator.canShare({ files: [f] })) { try { await navigator.share({ text: `${text}\n${url}`, files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  }
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  // On a computer: show the card, then let people take the picture, the words or both.
  const words = `${text}\n${url}`, src = blob ? URL.createObjectURL(blob) : '', pic = blob && navigator.clipboard && window.ClipboardItem;
  const d = modal(`<h2>Share it</h2>${src ? `<img class="card" src="${src}" width="1200" height="630" alt="A picture card of your result">` : ''}<textarea readonly rows="4" aria-label="Text to share"></textarea><p class="sub" role="status" hidden></p><div class="go">${src ? `<a class="btn" download="${file}" href="${src}">Save picture</a>` : ''}${pic ? '<button class="btn" id="cp">Copy picture</button>' : ''}<button class="btn primary" id="cw">${icon('share')}Copy text</button></div>`, 'mid');
  const t = $('textarea', d), say = (m) => { const e = $('[role=status]', d); e.hidden = false; e.textContent = m; }; t.value = words; d.addEventListener('close', () => { if (src) setTimeout(() => URL.revokeObjectURL(src), 1000); }, { once: true });
  $('#cw', d).onclick = async () => { try { await navigator.clipboard.writeText(words); toast('Copied. Paste it anywhere'); d.close(); } catch { t.select(); say('Press Ctrl or Cmd and C to copy.'); } };
  if (pic) $('#cp', d).onclick = async () => { try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Picture copied'); d.close(); } catch { say('This browser will not copy pictures. Save it instead.'); } };
}

export async function shareStorm(stage, R, s) {
  track('share', { kind: 'storm', basin: R.basin.key }); const v = kt5(s.peakV), d = `${MONTHS[R.env.month]} ${R.env.year}`;
  const blob = await card(stage, { v: s.peakV, look: s.look, cast: s.cast, size: Math.max(0.85, Math.min(1.15, s.size || 1)) }, [{ t: s.name === 'Your storm' ? 'I grew this' : s.name, y: 270, s: 84, w: 800 }, { t: strength(s.peakV, R.basin.term), y: 330, s: 40 }, { t: `${v} kt in the ${R.basin.place || R.basin.name}`, y: 384, s: 32, w: 500, c: '#dbe7f0' }]);
  send(`${s.name} peaked at ${v} kt (${strength(s.peakV, R.basin.term)}) in the weather of ${d}. Watch it grow:`, stormLink(R, s), blob, `storm-${v}kt.png`);
}
export async function shareGame(stage, D) {
  track('share', { kind: 'game', mode: D.mode }); const row = D.rows.map((r) => (r.hit ? '🎯' : r.near ? '🟡' : '🌀')).join('');
  const blob = await card(stage, D.top && { v: D.top.s.peakV, look: D.top.s.look, cast: D.top.s.cast }, [{ t: `${D.score}`, y: 290, s: 150, w: 800 }, { t: D.title, y: 356, s: 42 }, { t: `${D.rows.filter((r) => r.hit).length} of ${D.rows.length} strongest storms called`, y: 408, s: 30, w: 500, c: '#dbe7f0' }]);
  send(`Seed the Storm ${D.mode === 'daily' ? `daily ${D.date}` : D.label}\n${row}  ${D.score} points, ${D.title}`, page(), blob, `seed-the-storm-${D.score}.png`);
}
