/* globe.js — WebGL2 renderer for the synthetic satellite.
 *
 * One context draws every view on the page: the full-bleed map and any number
 * of small "floater" windows, each just a different camera into the same sky.
 * All rectangles are in CSS pixels, origin top-left.
 */
import { VERT, NOISE, PACK, CLOUD, SHADE, MAX_STORMS } from './shaders.js';
import { stormLook, platesFor } from './look.js';
import { PLATES } from './plates.js';

const RAD = Math.PI / 180;
export const NOISE_SIZE = 512;
const PLATE = 512, SKY = [4096, 1600];

/* Orthographic camera basis at (lon, lat): east, north, out. */
export function basis(lon, lat) {
  const a = lon * RAD, b = lat * RAD, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
  return { e: [-sa, ca, 0], n: [-sb * ca, -sb * sa, cb], o: [cb * ca, cb * sa, sb] };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* cam: { lon, lat, R (css px), x, y (css px, where the camera points) } */
export function project(cam, lon, lat) {
  const B = basis(cam.lon, cam.lat), P = basis(lon, lat).o;
  return { x: cam.x + dot(P, B.e) * cam.R, y: cam.y - dot(P, B.n) * cam.R, z: dot(P, B.o) };
}
export function projector(cam) {            // hoisted basis, for hot loops
  const B = basis(cam.lon, cam.lat), { e, n, o } = B, { x, y, R } = cam;
  return (lon, lat, out) => {
    const a = lon * RAD, b = lat * RAD, cb = Math.cos(b), X = cb * Math.cos(a), Y = cb * Math.sin(a), Z = Math.sin(b);
    out.x = x + (X * e[0] + Y * e[1]) * R;
    out.y = y - (X * n[0] + Y * n[1] + Z * n[2]) * R;
    out.z = X * o[0] + Y * o[1] + Z * o[2];
    return out;
  };
}
export function unproject(cam, px, py) {
  const u = (px - cam.x) / cam.R, v = (cam.y - py) / cam.R, r2 = u * u + v * v;
  if (r2 > 1) return null;
  const w = Math.sqrt(1 - r2), { e, n, o } = basis(cam.lon, cam.lat);
  const P = [0, 1, 2].map((k) => e[k] * u + n[k] * v + o[k] * w);
  return { lon: Math.atan2(P[1], P[0]) / RAD, lat: Math.asin(P[2]) / RAD };
}

export class Globe {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('webgl2-unavailable');
    this.dpr = 1; this.quality = 1; this.time = 0;
    this._build();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this._build(); if (this._base) { const had = [...this._want]; this.load(this._base); this.need(had); } if (this._env) this.setEnv(this._env); if (this._mpi) this.setMpi(this._mpi); });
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
    this.tDay = one(px(18, 34, 62)); this.tNight = one(px(0, 0, 0)); this.tCoast = one(px(0, 0, 0)); this.tMpi = one(px(110, 0, 0));
    this.tEnv = this._tex(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 0]));
    this.tAir = this._tex(gl.TEXTURE_3D, gl.LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([134, 128, 150, 0]));
    // Real cloud: one texture layer per storm plate, filled as plates arrive, and the wide sky.
    this.tPlates = this._tex(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 10, gl.RG8, PLATE, PLATE, PLATES.length);
    this.tSky = one(px(0, 0, 0)); this.tDetail = one(px(128, 0, 0)); this._want = new Set(); this.have = new Set();
    this.envDays = 0; this.fbo = null; this.fw = this.fh = 0;
  }

  _fbo(w, h) {
    if (this.fbo && this.fw >= w && this.fh >= h) return;
    const gl = this.gl; w = Math.max(w, this.fw); h = Math.max(h, this.fh);
    if (this.tCloud) gl.deleteTexture(this.tCloud);
    this.tCloud = this._tex(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.half ? gl.RGBA16F : gl.RGBA8, w, h);
    this.fbo = this.fbo || gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tCloud, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.half) { this.half = false; this.fw = this.fh = 0; return this._fbo(w, h); }
    this.fw = w; this.fh = h;
  }

  async _img(f, ...crop) {
    const r = await fetch(this._base + f); if (!r.ok) throw new Error(f); const b = await r.blob(), o = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };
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
    this._base = base;
    const gl = this.gl;
    const up = (name, fmt, f, mip) => this._img(f).then((im) => {
      const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if (im.width > max) return;                                  // keep the 1x1 stand-in rather than fail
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
    return Promise.all([up('tDay', 'rgb', 'earth/day.webp', true), up('tCoast', 'r', 'earth/coast.png', true), up('tNight', 'r', 'earth/night.webp', true), up('tDetail', 'r', 'clouds/detail.webp', true), sky]);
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
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.cssH = cssH;
  }

  /* rect {x,y,w,h}, cam, o { storms, ir, layer, layerMix, clouds, day, dim, grid, round, night, sun, fade } */
  render(rect, cam, o) {
    const gl = this.gl; if (this.lost) return;
    const d = this.dpr, q = Math.min(1, (o.quality || 1) * this.quality);
    const X = Math.round(rect.x * d), W = Math.round(rect.w * d), Hh = Math.round(rect.h * d), Y = this.canvas.height - Math.round(rect.y * d) - Hh;
    if (W < 2 || Hh < 2) return;
    const cw = Math.ceil(W * q), ch = Math.ceil(Hh * q);
    this._fbo(cw, ch);
    const vx = (cam.x - rect.x) * d, vy = (rect.h - (cam.y - rect.y)) * d, R = cam.R * d;
    const B = basis(cam.lon, cam.lat), M = [...B.e, ...B.n, ...B.o];
    const bind = (unit, target, t, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, t); gl.uniform1i(loc, unit); };
    const day = this.envDays ? (Math.min(this.envDays - 1, Math.max(0, o.day || 0)) + 0.5) / this.envDays : 0.5;
    const time = o.time == null ? this.time : o.time;

    if (this._mips) { this._mips = false; gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tPlates); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }

    // --- clouds into the half-float field
    let { p, u } = this.pCloud; gl.useProgram(p); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, cw, ch);
    gl.uniform4f(u.uView, vx * q, vy * q, R * q, d * q); gl.uniformMatrix3fv(u.uRot, false, M); gl.uniform2f(u.uOrg, 0, 0);
    bind(0, gl.TEXTURE_2D, this.tNoise, u.uNoise); bind(1, gl.TEXTURE_3D, this.tEnv, u.uEnv); bind(2, gl.TEXTURE_2D, this.tCoast, u.uCoast); bind(7, gl.TEXTURE_3D, this.tAir, u.uAir); bind(3, gl.TEXTURE_2D, this.tSky, u.uSky); bind(4, gl.TEXTURE_2D_ARRAY, this.tPlates, u.uPlates); bind(5, gl.TEXTURE_2D, this.tDetail, u.uDetail);
    gl.uniform4f(u.uEnvT, day, this.envDays ? 1 : 0, 0, 0); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uClouds, (o.clouds == null ? 1 : o.clouds) * (1 - 0.92 * (o.layer ? o.layerMix || 0 : 0)));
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

    // --- light it
    ({ p, u } = this.pShade); gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(X, Y, W, Hh);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(X, Y, W, Hh);
    if (o.round) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
    gl.uniform4f(u.uView, vx, vy, R, d); gl.uniformMatrix3fv(u.uRot, false, M); gl.uniform2f(u.uOrg, X, Y);
    bind(0, gl.TEXTURE_2D, this.tNoise, u.uNoise); bind(1, gl.TEXTURE_3D, this.tEnv, u.uEnv); bind(2, gl.TEXTURE_2D, this.tCoast, u.uCoast); bind(7, gl.TEXTURE_3D, this.tAir, u.uAir);
    bind(3, gl.TEXTURE_2D, this.tCloud, u.uCloud); bind(4, gl.TEXTURE_2D, this.tDay, u.uDay); bind(5, gl.TEXTURE_2D, this.tNight, u.uNight); bind(6, gl.TEXTURE_2D, this.tMpi, u.uMpi);
    gl.uniform4f(u.uEnvT, day, this.envDays ? 1 : 0, 0, 0);
    gl.uniform2f(u.uCloudRes, cw, ch); gl.uniform2f(u.uCloudOrg, 0, 0); gl.uniform1f(u.uCloudScale, q);
    gl.uniform1f(u.uIR, o.ir || 0); gl.uniform1f(u.uLayer, o.layer || 0); gl.uniform1f(u.uLayerMix, o.layerMix || 0);
    gl.uniform1f(u.uDim, o.dim == null ? 1 : o.dim); gl.uniform1f(u.uGrid, o.grid || 0); gl.uniform1f(u.uRound, (o.round || 0) * d);
    gl.uniform1f(u.uFade, o.fade == null ? 1 : o.fade); gl.uniform1f(u.uNightAmt, o.night || 0); gl.uniform1f(u.uTime, time);
    gl.uniform2f(u.uSize, W, Hh);
    const s = o.sun || [-0.62, 0.42, 0.66], m = Math.hypot(...s); gl.uniform3f(u.uSun, s[0] / m, s[1] / m, s[2] / m);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
  }

  /* Render one view off-screen and hand back a 2D canvas (share cards, note art). */
  snapshot(w, h, cam, o, scale = 2) {
    const c = this.canvas, keep = [c.width, c.height, this.dpr, this.cssH];
    c.width = w * scale; c.height = h * scale; this.dpr = scale;
    this.render({ x: 0, y: 0, w, h }, cam, { ...o, round: 0, quality: 1 });
    const out = document.createElement('canvas'); out.width = w * scale; out.height = h * scale;
    out.getContext('2d').drawImage(c, 0, 0);
    c.width = keep[0]; c.height = keep[1]; this.dpr = keep[2]; this.cssH = keep[3];
    return out;
  }
}
