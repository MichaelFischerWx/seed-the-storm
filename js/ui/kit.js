/* kit.js — small shared pieces: DOM helpers, icons, colours, storage. */
import { catIndex, CAT_SHORT } from '../sim/model.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
/* Safe for HTML; also keeps a number and its unit on one line. */
export const esc = (s) => String(s).replace(/(\d) (?=kt|km|°)/g, '$1\u00a0').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

/* Four storm identities. Checked pairwise for deuteranopia, protanopia and
 * tritanopia against the panel colour, and never shown without their letter. */
export const STORM = ['#29a3cf', '#89a200', '#f05290', '#8f54dc', '#b78600'];   // the fifth, gold, marks the best spot of the daily
/* Saffir–Simpson ladder: TD, TS, Cat 1–5. Always beside the number it stands for. */
export const CAT = ['#7d93a6', '#4fc3b0', '#f7e27a', '#f9b84b', '#f58a3c', '#ea4b3c', '#d93a9c'];
export const catColor = (v) => CAT[catIndex(v)];
export const catChip = (v) => `<span class="chip" style="--k:${catColor(v)}">${catIndex(v) > 1 ? 'Cat ' : ''}${CAT_SHORT[catIndex(v)]}</span>`;

const hex = (a) => `rgb(${a.map((x) => Math.round(x * 255)).join(',')})`;
const ramp = (stops) => (v) => { let k = stops[0][1]; for (let i = 1; i < stops.length; i++) { const [a] = stops[i - 1], [b, c] = stops[i]; let t = Math.max(0, Math.min(1, (v - a) / (b - a))); t = t * t * (3 - 2 * t); k = k.map((x, j) => x + (c[j] - x) * t); } return hex(k); };
/* The same ramps the globe paints with, for legends and ribbons. */
/* One scale for the numbers table, teal where a storm would thrive to magenta where it would not. */
export const favor = { shear: (kt) => shearColor(kt), rh: (rh) => shearColor((76 - rh) * 0.95), mpi: (kt) => shearColor((158 - kt) * 0.7) };
export const shearColor = ramp([[0, [0.02, 0.55, 0.56]], [10, [0.16, 0.7, 0.62]], [20, [0.86, 0.84, 0.72]], [30, [0.95, 0.45, 0.36]], [46, [0.62, 0.07, 0.35]]]);
export const heatColor = ramp([[30, [0.08, 0.09, 0.3]], [75, [0.25, 0.14, 0.47]], [108, [0.62, 0.15, 0.45]], [132, [0.9, 0.33, 0.26]], [152, [0.98, 0.64, 0.22]], [176, [1, 0.94, 0.66]]]);
export const airColor = ramp([[20, [0.5, 0.25, 0.1]], [40, [0.85, 0.62, 0.36]], [55, [0.9, 0.88, 0.78]], [70, [0.38, 0.68, 0.76]], [88, [0.05, 0.33, 0.56]]]);
/* ACE on the daily's answer map, 0 to 1 of the day's best: one hue, dark to bright gold. */
export const aceColor = ramp([[0, [0.24, 0.2, 0.13]], [0.35, [0.5, 0.36, 0.08]], [0.7, [0.87, 0.62, 0.1]], [1, [1, 0.94, 0.64]]]);
export const gradient = (f, a, b) => `linear-gradient(90deg,${Array.from({ length: 13 }, (_, i) => f(a + ((b - a) * i) / 12)).join(',')})`;
export const airWord = (rh) => (rh < 42 ? 'very dry' : rh < 55 ? 'dry' : rh < 68 ? 'fairly moist' : 'moist');
export const shearWord = (kt) => (kt < 12 ? 'calm' : kt < 22 ? 'moderate' : kt < 30 ? 'strong' : 'hostile');
const PT = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (d) => PT[Math.round(d / 22.5) % 16];

const P = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', play: 'M7 5l12 7-12 7z', pause: 'M8 5v14M16 5v14', skip: 'M5 5l9 7-9 7zM18 5v14',
  layers: 'M12 4l8 4.5-8 4.5-8-4.5zM4 13l8 4.5 8-4.5',
  map: 'M4 17c3-1 4-4 7-4s4 2 6-1 1-5 3-7M4 17v.01M20 5v.01',
  side: 'M8 7h8l5 11H3zM5.6 12.5h12.8M12 7v11', tag: 'M4 4.5h8.5L20.5 12l-7.5 7.5L4 12zM8.4 8.6v.01',
  share: 'M12 15V4M8 7.5L12 4l4 3.5M6 12v7h12v-7', plane: 'M3 13l18-7-7 15-3-6z', wind: 'M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3', check: 'M5 12.5l4.5 4.5L19 7',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z', aim: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', next: 'M5 12h14M13 6l6 6-6 6', star: 'M12 4l2.4 5 5.6.8-4 3.9 1 5.5-5-2.7-5 2.7 1-5.5-4-3.9 5.6-.8z',
};
export const icon = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;

const KEY = 'seedstorm_v2';
export const store = {
  get() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } },
  set(patch) { try { localStorage.setItem(KEY, JSON.stringify({ ...store.get(), ...patch })); } catch { /* private mode: play on without saving */ } },
};

export function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms);
}
/* The caption at the foot of the map: a headline, one plain line, and the storm it is about. */
export function cue(t, d, s) {
  const f = $('#frame'); let c = $('.cue', f); if (!t) { if (c) c.classList.remove('on'); return; } if (!c) { c = document.createElement('div'); c.className = 'cue'; f.append(c); }
  c.innerHTML = `${s ? `<span class="badge" style="--c:${STORM[s.i]}">${s.letter}</span>` : ''}<div><b>${esc(t)}</b>${d ? `<span>${esc(d)}</span>` : ''}</div>`;
  c.classList.remove('on'); void c.offsetWidth; c.classList.add('on');
}
/* GA4 events; silent when gtag is absent (local previews). */
export const track = (e, p) => { if (typeof window.gtag === 'function') window.gtag('event', e, p || {}); };

/* Modal built on <dialog>: focus trap, Escape and backdrop come for free. */
export function modal(html, cls = '') {
  const d = $('#dlg'); d.className = cls; d.innerHTML = `<button class="x icon-btn" data-close aria-label="Close">${icon('close')}</button>${html}`;
  d.onclick = (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); };
  if (!d.open) d.showModal(); d.scrollTop = 0; return d;
}
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
