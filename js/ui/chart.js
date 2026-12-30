/* chart.js — the race, drawn after the fact.
 *
 * Top: wind speed for all four storms on one axis, over the Saffir–Simpson
 * bands. Below, sharing the same time axis: what the selected storm was sitting
 * in (shear, humidity, ocean, land). Reading down any moment answers "why did it change
 * there?". Drag or arrow-key anywhere to move time; the globe follows.
 */
import { CAT_MIN, kt5, catIndex, CAT_SHORT } from '../sim/model.js';
import { STORM, CAT, shearColor, favor, el, esc } from './kit.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };

export function raceChart(host, storms, o) {
  let sel = o.sel, hr = o.hr;
  const end = Math.max(...storms.map((x) => x.track.length - 1)), hi = Math.max(80, ...storms.map((x) => x.peakV)) + 12;
  host.innerHTML = `<div class="plot" tabindex="0" role="slider" aria-label="Time in the race" aria-valuemin="0" aria-valuemax="${end}"><div class="cursor rule"></div><svg></svg><div class="cursor"><b></b></div></div>
    <div class="ribs"><div class="rib"><span>Shear</span><i></i></div><div class="rib"><span>Humidity</span><i></i></div><div class="rib"><span>Ocean</span><i></i></div><div class="rib"><span>Land</span><i></i></div></div><p class="scale"><span><i style="background:${shearColor(4)}"></i>helps</span><span><i style="background:${shearColor(36)}"></i>hurts</span></p>`;
  const plot = host.querySelector('.plot'), svg = host.querySelector('svg'), rule = host.querySelector('.rule'), cur = host.querySelector('.cursor:not(.rule)'), ribs = [...host.querySelectorAll('.rib i')];
  const L = 62, R = 10, T = 30, B = 20; let W = 0, H = 0;
  const X = (h) => L + ((W - L - R) * h) / end, Y = (v) => T + (H - T - B) * (1 - v / hi);

  function draw() {
    W = plot.clientWidth; H = plot.clientHeight; if (!W) return; svg.replaceChildren(); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    for (let c = 1; c < CAT_MIN.length; c++) {                                // category thresholds
      if (CAT_MIN[c] > hi - 4) break;
      svg.append(s('line', { x1: L, x2: W - R, y1: Y(CAT_MIN[c]), y2: Y(CAT_MIN[c]), class: 'grid' }));
      const top = Math.min(hi, CAT_MIN[c + 1] || 999); if ((Y(CAT_MIN[c]) - Y(top)) < 11) continue;
      svg.append(s('rect', { x: L - 4, width: 3, y: Y(top) + 1, height: Y(CAT_MIN[c]) - Y(top) - 2, rx: 1.5, fill: CAT[c] }));
      const t = s('text', { x: L - 9, y: (Y(CAT_MIN[c]) + Y(top)) / 2 + 4, class: 'ax', 'text-anchor': 'end' }); t.textContent = c > 1 ? `Cat ${CAT_SHORT[c]}` : 'Storm'; svg.append(t);
    }
    const every = end > 260 ? 72 : end > 130 ? 48 : 24;
    for (let h = 0; h <= end; h += every) { const t = s('text', { x: X(h), y: H - 4, class: 'ax', 'text-anchor': h ? 'middle' : 'start' }); t.textContent = h ? `day ${h / 24}` : 'start'; if (X(h) < W - 16) svg.append(t); }
    // The selected storm's eyewall replacements: a shaded span with two rings.
    const Z = storms[sel].track; for (let h = 0; h < Z.length; h++) if (Z[h].erc >= 0) {
      const a = h; while (h < Z.length && Z[h].erc >= 0) h++; const x = X(a), w = X(h - 1) - x; if (w < 3) continue;
      svg.append(s('rect', { x, width: w, y: T, height: H - T - B, class: 'erc' })); for (const r of [2.5, 6]) svg.append(s('circle', { cx: x + w / 2, cy: H - B - 10, r, class: 'erc' }));
    }
    const line = (x) => x.track.reduce((d, p, i) => d + (i % 3 && i !== x.track.length - 1 ? '' : `${i ? 'L' : 'M'}${X(p.hr).toFixed(1)} ${Y(p.v).toFixed(1)}`), '');
    const order = storms.map((x, i) => i).sort((a, b) => (a === sel) - (b === sel));
    for (const i of order) {
      const x = storms[i], on = i === sel;
      if (on) svg.append(s('path', { d: line(x), fill: 'none', stroke: '#0a1824', 'stroke-width': 6 }));
      svg.append(s('path', { d: line(x), fill: 'none', stroke: STORM[x.i], 'stroke-width': on ? 3 : 2, opacity: on ? 1 : 0.75, 'stroke-linejoin': 'round' }));
    }
    // Letter badges at each peak, nudged apart when peaks nearly coincide.
    const pins = s('g', {}); svg.append(pins); const put = [];   // the selected storm's badge sits on its true peak; the others make room
    for (const i of [...order].reverse()) {
      const x = storms[i]; const hit = (a, b) => put.some((q) => Math.hypot(q[0] - a, q[1] - b) < 20), clip = (a) => Math.max(L + 10, Math.min(W - R - 10, a)); let px = clip(X(x.peakHr)), py = Y(x.peakV); const x0 = px, s0 = put.length && x0 < put[0][0] ? -1 : 1;
      for (let k = 1; k < 9 && hit(px, py); k++) px = clip(x0 + s0 * (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 11); put.push([px, py]);
      const g = s('g', { class: 'pk' }); g.append(s('circle', { cx: px, cy: py, r: 9, fill: STORM[x.i], stroke: '#0a1824', 'stroke-width': 2 })); const t = s('text', { x: px, y: py + 4, 'text-anchor': 'middle' }); t.textContent = x.letter; g.append(t); pins.prepend(g);
    }
    // Ribbons for the selected storm.
    const T0 = storms[sel].track, n = T0.length - 1, frac = (n / end) * 100;
    const stops = (f) => { const a = []; for (let h = 0; h <= n; h += Math.max(3, Math.round(n / 60))) a.push(`${f(T0[h])} ${((h / n) * 100).toFixed(1)}%`); return `linear-gradient(90deg,${a.join(',')})`; };
    const pad = (e, g) => { e.style.background = g; e.style.width = `calc((100% - ${L + R}px) * ${frac / 100})`; };
    pad(ribs[0], stops((p) => favor.shear(p.shear))); pad(ribs[1], stops((p) => favor.rh(p.rh))); pad(ribs[2], stops((p) => (p.lf > 0.5 ? '#25313c' : favor.mpi(p.mpi)))); pad(ribs[3], stops((p) => `color-mix(in srgb,#c9a46a ${Math.round(Math.min(1, p.lf) * 100)}%,#17303f)`));
    ribs[3].parentNode.hidden = !T0.some((p) => p.lf > 0.2);
    move(hr);
  }
  function move(h) {
    hr = Math.max(0, Math.min(end, Math.round(h))); const x = storms[sel], p = x.track[Math.min(hr, x.track.length - 1)], gone = hr > x.track.length - 1;
    cur.style.transform = rule.style.transform = `translateX(${X(hr)}px)`; host.style.setProperty('--cx', `${X(hr)}px`);
    const b = cur.firstElementChild; b.textContent = gone ? `${x.name} is gone` : `${kt5(p.v)} kt · ${p.erc >= 0 ? 'replacing its eyewall' : `shear ${Math.round(p.shear)} · humidity ${Math.round(p.rh)}%`}`;
    b.style.transform = `translateX(${Math.max(L - X(hr), Math.min(W - R - X(hr) - b.offsetWidth, -b.offsetWidth / 2))}px)`;
    plot.setAttribute('aria-valuenow', hr); plot.setAttribute('aria-valuetext', `Day ${(hr / 24).toFixed(1)}, ${x.name} ${gone ? 'dissipated' : kt5(p.v) + ' knots'}`);
  }
  const at = (e) => { const r = plot.getBoundingClientRect(); move(((e.clientX - r.left - L) / (W - L - R)) * end); o.onScrub(hr); };
  plot.onpointerdown = (e) => { plot.setPointerCapture(e.pointerId); at(e); plot.onpointermove = at; };
  plot.onpointerup = plot.onpointercancel = () => { plot.onpointermove = (e) => e.pointerType === 'mouse' && at(e); };
  plot.onpointermove = (e) => e.pointerType === 'mouse' && at(e);
  plot.onkeydown = (e) => { const d = { ArrowRight: 6, ArrowLeft: -6, PageUp: 24, PageDown: -24 }[e.key]; if (d) { e.preventDefault(); move(hr + d); o.onScrub(hr); } };
  const ro = new ResizeObserver(draw); ro.observe(plot);
  return { select(i, h) { sel = i; if (h != null) hr = h; draw(); }, destroy() { ro.disconnect(); } };
}
