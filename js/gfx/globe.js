/* globe.js — WebGL2 renderer for the synthetic satellite.
 *
 * One context draws every view on the page: the full-bleed map and any number
 * of small "floater" windows, each just a different camera into the same sky.
 * All rectangles are in CSS pixels, origin top-left.
 */
import { VERT, NOISE, PACK, CLOUD, SHADE, LENS, LIGHT, MAX_STORMS } from './shaders.js';
import { stormLook, platesFor } from './look.js';
import { PLATES } from './plates.js';

const RAD = Math.PI / 180;
export const NOISE_SIZE = 512;
const TALL = (17 / 6371) * 1.5;             // height of the coldest tops, stretched a little so the relief reads
const PLATE = 512, SKY = [4096, 1600];

/* Camera axes at (lon, lat): right, up, out. With no heading, right is east and up is north. */
export function basis(lon, lat, head = 0) {
  const a = lon * RAD, b = lat * RAD, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), o = [cb * ca, cb * sa, sb];
  let e = [-sa, ca, 0], n = [-sb * ca, -sb * sa, cb];
  if (head) { const c = Math.cos(head), s = Math.sin(head); [e, n] = [e.map((x, k) => c * x - s * n[k]), e.map((x, k) => s * x + c * n[k])]; }
  return { e, n, o };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* cam: { lon, lat, R (css px), x, y (css px, where the camera points),
 *        tilt (radians from straight down), head (radians, clockwise from north), near (1 / distance to the aim point, in Earth radii) } */
export function project(cam, lon, lat, up) { return projector(cam, up)(lon, lat, {}); }
export function projector(cam, up = 0) {    // hoisted basis, for hot loops; up: height above the sea as a share of the tallest cloud
  const { e, n, o } = basis(cam.lon, cam.lat, cam.head), { x, y, R } = cam, tilt = cam.tilt || 0, k = cam.near || 0, ct = Math.cos(tilt), st = Math.sin(tilt), H = 1 + up * TALL;
  return (lon, lat, out) => {
    const a = lon * RAD, b = lat * RAD, cb = Math.cos(b), X = cb * Math.cos(a), Y = cb * Math.sin(a), Z = Math.sin(b);
    const u = H * (X * e[0] + Y * e[1] + Z * e[2]), v = H * (X * n[0] + Y * n[1] + Z * n[2]), w = H * (X * o[0] + Y * o[1] + Z * o[2]);
    if (!tilt && !k) { out.x = x + u * R; out.y = y - v * R; out.z = w; return out; }
    const f = 1 - k * (ct * (w - 1) - st * v), vy = -st - k * v, vz = ct + k * (1 - w);
    out.x = x + (u * R) / f; out.y = y - ((ct * v + st * (w - 1)) * R) / f;
    out.z = (-k * u * u + v * vy + w * vz) / Math.hypot(k * u, vy, vz);        // cosine between straight up and the camera
    return out;
  };
}
export function unproject(cam, px, py) {   // straight-down views only
  if (cam.tilt || cam.near) return null;
  const u = (px - cam.x) / cam.R, v = (cam.y - py) / cam.R, r2 = u * u + v * v;
  if (r2 > 1) return null;
  const w = Math.sqrt(1 - r2), { e, n, o } = basis(cam.lon, cam.lat);
  const P = [0, 1, 2].map((k) => e[k] * u + n[k] * v + o[k] * w);
  return { lon: Math.atan2(P[1], P[0]) / RAD, lat: Math.asin(P[2]) / RAD };
}

/* Regions with a sharper picture of their land (assets/earth/land): west, south, east, north. */
export const LAND = { gulf: [-100, 18, -77, 38], atl: [-100, 5, -56, 46], epac: [-120, 5, -80, 36], wpac: [104, 0, 147, 46], nio: [48, 3, 102, 32] };

export class Globe {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('webgl2-unavailable');
    this.dpr = 1; this.quality = 1; this.time = 0;
    this._build();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { const had = [...this._want]; this.lost = false; this._build(); if (this._base) { this.load(this._base); this.need(had); } if (this._env) this.setEnv(this._env); if (this._mpi) this.setMpi(this._mpi); });
  }

  _program(fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [t, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      p._sh = (p._sh || []).concat(s);
    }
    gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    return p;
  }
  _finish(p) {
    const gl = this.gl;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('shader: ' + (p._sh.map((s) => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p)));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i), k = a.name.replace('[0]', ''); u[k] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  _tex(target, min, mag, wrapS, wrapT) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrapS); gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrapT);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return t;
  }

  /* Everything that lives on the GPU. Runs again if the context is lost, which
   * phones do when the player switches apps, so extensions are asked for here. */
  _build() {
    const gl = this.gl;
    this.half = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')); this.tCloud = null;
    // Kick off all compiles before querying any, so drivers can parallelise.
    const raw = [NOISE, PACK, CLOUD, SHADE].map((s) => this._program(s));
    [this.pNoise, this.pPack, this.pCloud, this.pShade] = raw.map((p) => this._finish(p));
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const N = NOISE_SIZE;
    this.tNoise = this._tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.REPEAT, gl.REPEAT);
    gl.texStorage2D(gl.TEXTURE_2D, 10, gl.RGBA8, N, N);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tNoise, 0);
    gl.viewport(0, 0, N, N); gl.useProgram(this.pNoise.p); gl.uniform1f(this.pNoise.u.uN, N); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, this.tNoise); gl.generateMipmap(gl.TEXTURE_2D);
    gl.deleteFramebuffer(fb);

    const px = (r, g, b) => new Uint8Array([r, g, b, 255]);
    const one = (c) => { const t = this._tex(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, c); return t; };
    this.tDay = one(px(52, 60, 42)); this.tNight = one(px(0, 0, 0)); this.tCoast = one(px(0, 0, 0)); this.tGround = one(px(128, 0, 0)); this.tMpi = one(px(110, 0, 0));
    this.tTileC = one(px(0, 0, 0)); this.tTileS = one(px(0, 0, 0)); this.tile = this.tileNext = null;
    this.tEnv = this._tex(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 0]));
    this.tAir = this._tex(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([134, 128, 150, 0]));
    // Real cloud: one texture layer per storm plate, filled as plates arrive, and the wide sky.
    this.tPlates = this._tex(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 10, gl.RG8, PLATE, PLATE, PLATES.length);
    this.tSky = one(px(0, 0, 0)); this.tDetail = one(px(128, 0, 0)); this._want = new Set(); this.have = new Set();
    this.pCloudT = this.pShadeT = this._leaning = null; this.envDays = 0; this.fbo = this.fboL = this.tLit = this.tPic = this.fboP = null; this.fw = this.fh = 0;
  }

  /* The leaning camera has its own build of both passes, so the map never pays for it. */
  lean(start) {                              // start: compile in the background, ready for when it is wanted
    if (this.pShadeT || this.lost) return;
    const raw = this._leaning || (this._leaning = [CLOUD, SHADE, LIGHT, LENS].map((s) => this._program(s.includes('#define TILT') ? s : s.replace('#version 300 es', '#version 300 es\n#define TILT'))));
    if (!start) { [this.pCloudT, this.pShadeT, this.pLight, this.pLens] = raw.map((p) => this._finish(p)); this._leaning = null; }
  }
  /* Has the driver finished building it? Asking too early would freeze the page. */
  leanReady() {
    if (this.pShadeT) return true; if (!this._leaning) { this.lean(true); return false; } const gl = this.gl, x = gl.getExtension('KHR_parallel_shader_compile');
    return !x || this._leaning.every((p) => gl.getProgramParameter(p, x.COMPLETION_STATUS_KHR));
  }

  _fbo(w, h) {
    if (this.fbo && this.fw >= w && this.fh >= h) return;
    const gl = this.gl; w = Math.max(w, this.fw); h = Math.max(h, this.fh);
    if (this.tCloud) gl.deleteTexture(this.tCloud); if (this.tLit) { gl.deleteTexture(this.tLit); this.tLit = null; }
    this.tCloud = this._tex(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.half ? gl.RGBA16F : gl.RGBA8, w, h);
    this.fbo = this.fbo || gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tCloud, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.half) { this.half = false; this.fw = this.fh = 0; return this._fbo(w, h); }
    this.fw = w; this.fh = h;
  }

  /* A second field of the same size, for the lit columns of the side view. */
  _fboL() {
    if (this.tLit) return; const gl = this.gl;
    this.tLit = this._tex(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 1, this.half ? gl.RGBA16F : gl.RGBA8, this.fw, this.fh);
    this.fboL = this.fboL || gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboL); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tLit, 0);
  }

  /* The finished side view, held back for the lens pass. Exactly the size of the picture, with small copies for the glow. */
  _fboP(w, h) {
    const gl = this.gl; if (this.tPic && this.pw === w && this.ph === h) return gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboP);
    if (this.tPic) gl.deleteTexture(this.tPic); this.pw = w; this.ph = h;
    this.tPic = this._tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_NEAREST, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, Math.min(8, 1 + Math.floor(Math.log2(Math.max(w, h)))), gl.RGBA8, w, h);
    this.fboP = this.fboP || gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboP); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tPic, 0);
  }

  async _img(f, ...crop) {
    let r; for (let k = 0; ; k++) {                          // a static host can drop the odd request
      try { r = await fetch(this._base + f); if (r.ok) break; throw new Error(`${f} ${r.status}`); } catch (e) { if (k > 1) throw e; await new Promise((w) => setTimeout(w, 700 * 3 ** k)); }
    }
    const b = await r.blob(), o = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };
    return crop.length ? Promise.all(crop.map((c) => createImageBitmap(b, ...c, o))) : createImageBitmap(b, o);
  }
  _grey(im) {
    const gl = this.gl, t = this._tex(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, im); im.close && im.close(); return t;
  }
  /* Two grey pictures (visible, infrared) into the G and R of one texture (or layer). */
  _pack(v, t, tex, layer, w, h) {
    const gl = this.gl, a = this._grey(v), b = this._grey(t), fb = gl.createFramebuffer(), { p, u } = this.pPack;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);
    if (layer == null) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0); else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, layer);
    gl.viewport(0, 0, w, h); gl.useProgram(p); gl.uniform2f(u.uPx, 1 / w, 1 / h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a); gl.uniform1i(u.uV, 0); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, b); gl.uniform1i(u.uT, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(a); gl.deleteTexture(b); gl.activeTexture(gl.TEXTURE0);
  }

  load(base) {
    this._base = base; const again = this._land; this._land = null; if (again) this.land(again);   // after a lost context
    const gl = this.gl;
    const up = (name, fmt, f, mip) => this._img(f).then(async (im) => {
      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if (im.width > max) im = await createImageBitmap(im, { resizeWidth: max, resizeHeight: Math.round((im.height * max) / im.width), resizeQuality: 'high', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const t = this._tex(gl.TEXTURE_2D, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.LINEAR, gl.REPEAT, name === 'tDetail' ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, fmt === 'r' ? gl.R8 : gl.RGB8, fmt === 'r' ? gl.RED : gl.RGB, gl.UNSIGNED_BYTE, im);
      if (mip) gl.generateMipmap(gl.TEXTURE_2D);
      this[name] = t; im.close && im.close();
    });
    const sky = Promise.all([this._img('clouds/sky_v.webp'), this._img('clouds/sky_t.webp')]).then(([v, t]) => {
      const [w, h] = SKY, k = this._tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE); gl.texStorage2D(gl.TEXTURE_2D, 12, gl.RG8, w, h);
      this._pack(v, t, k, null, w, h); gl.bindTexture(gl.TEXTURE_2D, k); gl.generateMipmap(gl.TEXTURE_2D); this.tSky = k;
    });
    const earth = [up('tDay', 'rgb', 'earth/day.webp', true), up('tCoast', 'r', 'earth/coast.webp', true)]; Promise.allSettled(earth).then(() => { this.painted = true; });
    return Promise.all([...earth, up('tGround', 'r', 'earth/ground.webp', true), up('tNight', 'r', 'earth/night.webp', true), up('tDetail', 'r', 'clouds/detail.webp', true), sky]);
  }

  /* Bring in the sharper picture of one region's land. It fades in when it arrives; until then,
   * and on a connection set to save data, the world picture does. */
  land(name) {
    if (this._land === name || !LAND[name] || (navigator.connection && navigator.connection.saveData)) return;
    this._land = name; const gl = this.gl;
    const up = (im, inner, fmt) => { const t = this._tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, inner, fmt, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D); return t; };
    Promise.all([this._img(`earth/land/${name}.webp`), this._img(`earth/land/${name}_c.webp`)]).then(([c, s]) => {
      if (this._land !== name || this.lost) return; const [w, , e] = LAND[name];
      if (this.tileNext) { gl.deleteTexture(this.tileNext.c); gl.deleteTexture(this.tileNext.s); }
      this.tileNext = { box: LAND[name], fine: Math.log2(c.width / (e - w) / (6144 / 360)), c: up(c, gl.RGB8, gl.RGB), s: up(s, gl.R8, gl.RED), at: performance.now() }; c.close && c.close(); s.close && s.close();
    }).catch(() => { if (this._land === name) this._land = null; });
  }
  /* The region in use and how far it shows. An old one fades out before the next fades in. */
  _tile() {
    const gl = this.gl, now = performance.now(), n = this.tileNext;
    if (n) { const k = this.tile ? 1 - (now - n.at) / 400 : 0; if (k > 0) return k; if (this.tile) { gl.deleteTexture(this.tTileC); gl.deleteTexture(this.tTileS); } this.tTileC = n.c; this.tTileS = n.s; this.tile = n; n.at = now; this.tileNext = null; }
    return this.tile ? Math.min(1, (now - this.tile.at) / 700) : 0;
  }

  /* Fetch storm plates (indices into PLATES). Resolves when they are all on the GPU. */
  need(list) {
    const gl = this.gl, todo = [...list].filter((i) => !this._want.has(i)); this._plate = this._plate || new Map();
    for (const i of todo) {
      this._want.add(i); const want = this._want;
      this._plate.set(i, this._img(`clouds/${String(PLATES[i].id).padStart(3, '0')}.webp`, [0, 0, 512, 512], [0, 512, 256, 256]).then(([v, t]) => {
        if (want !== this._want) return;                           // the context was lost and rebuilt meanwhile
        this._pack(v, t, this.tPlates, i, PLATE, PLATE); this.have.add(i); this._mips = true;
      }).catch(() => { setTimeout(() => want.delete(i), 6000); }));   // try again later
    }
    return Promise.all([...list].map((i) => this._plate.get(i)));
  }
  /* The plates these storm states will use. Await it before a one-off snapshot. */
  ready(states) { return this.need(new Set(states.flatMap((s) => platesFor(s).map((p) => p[0])))); }

  /* env: { nx, ny, days, data: RGBA bytes, air: { nx, ny, data } } built by sim/env.js */
  setEnv(env) {
    const gl = this.gl; this._env = env;
    gl.bindTexture(gl.TEXTURE_3D, this.tEnv); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, env.nx, env.ny, env.days, 0, gl.RGBA, gl.UNSIGNED_BYTE, env.data);
    gl.bindTexture(gl.TEXTURE_3D, this.tAir); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, env.air.nx, env.air.ny, env.days, 0, gl.RGBA, gl.UNSIGNED_BYTE, env.air.data);
    this.envDays = env.days;
  }
  setMpi(m) {
    const gl = this.gl; this._mpi = m;
    gl.bindTexture(gl.TEXTURE_2D, this.tMpi); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m.nx, m.ny, 0, gl.RED, gl.UNSIGNED_BYTE, m.data);
  }

  resize(cssW, cssH, dpr) {
    this.dpr = dpr; const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; this.blank = true; }
    this.cssH = cssH;
  }

  /* rect {x,y,w,h}, cam, o { storms, ir, layer, layerMix, clouds, day, dim, grid, round, night, sun, fade } */
  render(rect, cam, o) {
    const gl = this.gl; if (this.lost) return;
    const d = this.dpr, q = Math.min(1, (o.quality || 1) * this.quality);
    const X = Math.round(rect.x * d), W = Math.round(rect.w * d), Hh = Math.round(rect.h * d), Y = this.canvas.height - Math.round(rect.y * d) - Hh;
    if (W < 2 || Hh < 2) return;
    const vx = (cam.x - rect.x) * d, vy = (rect.h - (cam.y - rect.y)) * d, R = cam.R * d, tilt = cam.tilt || 0, near = cam.near || 0; let T = !this.noLean && (tilt > 1e-3 || near > 1e-3);
    if (T) try { this.lean(); } catch (e) { console.warn('side view:', e); this.noLean = true; T = false; }   // then look straight down instead
    // Seen at a slant, tall cloud is drawn from field just below the picture, so allow a margin there.
    const tall = TALL * Math.min(1, tilt * 4), foot = T ? Math.ceil(Math.min(Hh * 0.25, tall * Math.sin(tilt) * R * 2)) : 0;
    const cw = Math.ceil(W * q), ch = Math.ceil((Hh + foot) * q);
    this._fbo(cw, ch); if (T) this._fboL();
    const s0 = o.sun || [-0.62, 0.42, 0.66], sm = Math.hypot(...s0), hc = Math.cos(cam.head || 0), hs = Math.sin(cam.head || 0);
    const sun = [(hc * s0[0] - hs * s0[1]) / sm, (hs * s0[0] + hc * s0[1]) / sm, s0[2] / sm];                 // the sun stays put when the camera turns
    const B = basis(cam.lon, cam.lat, cam.head), M = [...B.e, ...B.n, ...B.o];
    const bind = (unit, target, t, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, t); gl.uniform1i(loc, unit); };
    const day = this.envDays ? (Math.min(this.envDays - 1, Math.max(0, o.day || 0)) + 0.5) / this.envDays : 0.5;
    const time = o.time == null ? this.time : o.time;

    if (this._mips) { this._mips = false; gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tPlates); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }

    // --- clouds into the half-float field
    let { p, u } = T ? this.pCloudT : this.pCloud; gl.useProgram(p); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, cw, ch);
    gl.uniform4f(u.uView, vx * q, (vy + foot) * q, R * q, d * q); if (T) gl.uniform4f(u.uTilt, Math.cos(tilt), Math.sin(tilt), near, tall); gl.uniformMatrix3fv(u.uRot, false, M); gl.uniform2f(u.uOrg, 0, 0);
    bind(0, gl.TEXTURE_2D, this.tNoise, u.uNoise); bind(1, gl.TEXTURE_3D, this.tEnv, u.uEnv); bind(2, gl.TEXTURE_2D, this.tCoast, u.uCoast); bind(7, gl.TEXTURE_3D, this.tAir, u.uAir); bind(3, gl.TEXTURE_2D, this.tSky, u.uSky); bind(4, gl.TEXTURE_2D_ARRAY, this.tPlates, u.uPlates); bind(5, gl.TEXTURE_2D, this.tDetail, u.uDetail);
    gl.uniform4f(u.uEnvT, day, this.envDays ? 1 : 0, o.sky || 0, 0); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uClouds, (o.clouds == null ? 1 : o.clouds) * (1 - 0.92 * (o.layer ? o.layerMix || 0 : 0)));
    const ss = (o.storms || []).filter((s) => { const P = basis(s.lon, s.lat); s._b = P; return (s.life == null || s.life > 0.004) && dot(P.o, B.o) > -0.2; }).slice(0, MAX_STORMS);
    gl.uniform1i(u.uCount, ss.length);
    if (ss.length) {
      const f = { C: [], E: [], N: [], A: [], K: [], D: [], R: [], Pi: [], Pw: [], Pa: [], Ps: [], Pe: [] }, ask = [];
      for (const s of ss) {
        const L = stormLook(s); f.C.push(...s._b.o); f.E.push(...s._b.e); f.N.push(...s._b.n);
        const use = L.P.filter((p) => { if (this.have.has(p.i)) return true; ask.push(p.i); return false; }), sum = use.reduce((a, p) => a + p.w, 0) || 1;
        if (!use.length) L.A[3] = 0;                               // nothing to show yet: leave the open sky
        f.A.push(...L.A); f.K.push(...L.K); f.D.push(...L.D); f.R.push(...L.R);
        for (let k = 0; k < 4; k++) { const p = use[k] || { i: 0, w: 0, turn: 0, scale: 1, eye: 0 }; f.Pi.push(p.i); f.Pw.push(p.w / sum); f.Pa.push(p.turn); f.Ps.push(p.scale); f.Pe.push(p.eye); }
      }
      if (ask.length) this.need(ask);
      for (const k of ['C', 'E', 'N']) gl.uniform3fv(u['u' + k], f[k]);
      for (const k of ['A', 'K', 'D', 'R', 'Pi', 'Pw', 'Pa', 'Ps', 'Pe']) gl.uniform4fv(u['u' + k], f[k]);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (T) {                                                       // how much sun each column gets
      ({ p, u } = this.pLight); gl.useProgram(p); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboL);
      gl.uniform4f(u.uView, vx * q, (vy + foot) * q, R * q, d * q); gl.uniform4f(u.uTilt, Math.cos(tilt), Math.sin(tilt), near, tall); gl.uniform2f(u.uOrg, 0, 0);
      bind(3, gl.TEXTURE_2D, this.tCloud, u.uCloud); gl.uniform2f(u.uCloudRes, cw, ch); gl.uniform3f(u.uSun, ...sun);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // --- draw it
    ({ p, u } = T ? this.pShadeT : this.pShade); gl.useProgram(p);
    const lens = T && !o.round && !this.plain && Math.max(W, Hh) >= 128;                       // the big side view goes through a lens first
    if (lens) { this._fboP(W, Hh); gl.viewport(0, 0, W, Hh); } else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(X, Y, W, Hh); gl.enable(gl.SCISSOR_TEST); gl.scissor(X, Y, W, Hh); }
    if (o.round) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
    gl.uniform4f(u.uView, vx, vy, R, d); if (T) gl.uniform4f(u.uTilt, Math.cos(tilt), Math.sin(tilt), near, tall); gl.uniformMatrix3fv(u.uRot, false, M); gl.uniform2f(u.uOrg, lens ? 0 : X, lens ? 0 : Y);
    bind(0, gl.TEXTURE_2D, this.tNoise, u.uNoise); bind(1, gl.TEXTURE_3D, this.tEnv, u.uEnv); bind(2, gl.TEXTURE_2D, this.tCoast, u.uCoast); bind(7, gl.TEXTURE_3D, this.tAir, u.uAir);
    bind(3, gl.TEXTURE_2D, T ? this.tLit : this.tCloud, u.uCloud); bind(4, gl.TEXTURE_2D, this.tDay, u.uDay); bind(5, gl.TEXTURE_2D, this.tNight, u.uNight); bind(6, gl.TEXTURE_2D, this.tMpi, u.uMpi); bind(8, gl.TEXTURE_2D, this.tGround, u.uGround);
    { const k = this._tile(), t = this.tile, [w, s, e, n] = t ? t.box : [0, 0, 1, 1]; bind(9, gl.TEXTURE_2D, this.tTileC, u.uTileC); bind(10, gl.TEXTURE_2D, this.tTileS, u.uTileS); gl.uniform4f(u.uTile, (w + 180) / 360, (90 - n) / 180, 360 / (e - w), 180 / (n - s)); gl.uniform2f(u.uTileK, k * k * (3 - 2 * k), t ? t.fine : 0); }
    gl.uniform4f(u.uEnvT, day, this.envDays ? 1 : 0, 0, 0);
    gl.uniform2f(u.uCloudRes, cw, ch); gl.uniform2f(u.uCloudOrg, 0, foot * q); gl.uniform1f(u.uCloudScale, q);
    gl.uniform1f(u.uIR, o.ir || 0); gl.uniform1f(u.uLayer, o.layer || 0); gl.uniform1f(u.uLayerMix, o.layerMix || 0);
    gl.uniform1f(u.uDim, o.dim == null ? 1 : o.dim); gl.uniform1f(u.uGrid, o.grid || 0); gl.uniform1f(u.uRound, (o.round || 0) * d);
    gl.uniform1f(u.uFade, o.fade == null ? 1 : o.fade); gl.uniform1f(u.uNightAmt, o.night || 0); gl.uniform1f(u.uTime, time);
    if (T) { const b = o.bolt; if (b) { const c = Math.cos(b[1] / 57.29578); gl.uniform4f(u.uBolt, c * Math.cos(b[0] / 57.29578), c * Math.sin(b[0] / 57.29578), Math.sin(b[1] / 57.29578), b[2]); } else gl.uniform4f(u.uBolt, 0, 0, 0, 0); }
    gl.uniform2f(u.uSize, W, Hh);
    gl.uniform3f(u.uSun, ...sun);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (lens) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(X, Y, W, Hh); gl.enable(gl.SCISSOR_TEST); gl.scissor(X, Y, W, Hh);
      ({ p, u } = this.pLens); gl.useProgram(p); bind(0, gl.TEXTURE_2D, this.tPic, u.uPic); gl.generateMipmap(gl.TEXTURE_2D);
      gl.uniform4f(u.uLens, X, Y, 0.30 * Math.min(1, tilt * 2), 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
  }

  /* Render one view off-screen and hand back a 2D canvas (share cards, note art). */
  snapshot(w, h, cam, o, scale = 2) {
    const c = this.canvas, keep = [c.width, c.height, this.dpr, this.cssH];
    c.width = w * scale; c.height = h * scale; this.dpr = scale;
    this.render({ x: 0, y: 0, w, h }, cam, { ...o, round: 0, quality: 1 });
    const out = document.createElement('canvas'); out.width = w * scale; out.height = h * scale;
    out.getContext('2d').drawImage(c, 0, 0);
    c.width = keep[0]; c.height = keep[1]; this.dpr = keep[2]; this.cssH = keep[3]; this.blank = true;
    return out;
  }
}
