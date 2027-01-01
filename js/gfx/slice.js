/* slice.js: a storm cut through the middle, seen edge-on. For the Storm Lab.
 *
 * One fragment shader paints the cut: sky, the far wall of the eye, cloud lit
 * through itself, rain, sea and the warm layer under it. On the ink canvas,
 * parcels of air ride the same shapes: in along the sea, up the eyewall, out at
 * the top, slowly down in the eye. geometry() is the one description of the
 * storm that the shader, the parcels and the labels all share.
 *
 * It is a diagram, not a simulation: the shapes follow what is known of real
 * storms (an eyewall that leans outward, a shield near 14 km, tilt and lost
 * cloud on the upshear side) and are driven by the Lab's wind, shear, humidity
 * and sea. Heights are stretched about tenfold.
 */
import { smooth } from './look.js';

const lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

/* v and shear in kt, rh in %, sst in C, cool 0..1 (how much of the ocean's supply is lost), land 0..1 */
export function geometry({ v, shear, rh, sst, cool = 0, land = 0 }) {
  const i = smooth(28, 140, v), lop = smooth(9, 36, shear) * (1 - 0.35 * i), dead = land * (1 - 0.55 * i);
  return {
    i, lop, eye: smooth(58, 92, v) * (1 - 0.75 * lop) * (1 - dead), act: clamp(0.42 + 0.58 * i) * (1 - 0.45 * dead) * lerp(0.62, 1, smooth(20, 55, rh)),
    rm: lerp(50, 25, i), top: (11.6 + 4 * i) * (1 - 0.16 * dead), tilt: Math.min(46, shear * 1.25) * (1 - 0.72 * i), cool,
    left: (70 + 125 * i) * (1 - 0.72 * lop), right: 80 + 125 * i + 70 * lop, moist: smooth(24, 68, rh), dry: smooth(50, 24, rh), land, heat: smooth(23.5, 30.5, sst),
  };
}
const rin = (g, z) => g.rm * 0.8 + z * lerp(0.9, 1.45, g.i);
const off = (g, z) => g.tilt * (z / 12) ** 1.2;
const wide = (g, z) => lerp(34, 19, g.i) + z * 0.9;
const topOf = (g, s) => g.top * (s > 0 ? 1 : 1 - 0.42 * g.lop);

const FRAG = `#version 300 es
precision highp float; out vec4 o;
uniform sampler2D uNoise; uniform vec4 uMap, uA, uB, uC, uD; uniform float uTime;
// uMap: centre x, sea level y (px), km per px across and up. uA: i, lop, eye, act. uB: rm, top, tilt, cool. uC: left, right, moist, dry. uD: land edge km, heat, fade, sea depth in km units
float hsh(vec2 p){ return fract(52.9829189*fract(dot(p, vec2(.06711056, .00583715)))); }
float rin(float z){ return uB.x*.8 + z*mix(.9, 1.45, uA.x); }
float off(float z){ return uB.z*pow(max(z, 0.)/12., 1.2); }
float wide(float z){ return mix(34., 19., uA.x) + z*.9; }

float bil(vec2 q){ return texture(uNoise, q).g*.62 + texture(uNoise, q*2.3 + .37).g*.27 + texture(uNoise, q*5.1 + .11).a*.11; }
float bandAt(float f, float s, float z){ return uB.x + 58. + f*46. + 6.*sin(uTime*.05 + f*2.1 + s) + z*1.1; }
float swell(float f, float s){ return .64 + .36*sin(uTime*.10 + f*2.4 + s*1.3); }

/* Cloud at (km across, km up): 0 clear to 1 solid. Shapes are measured in widths of a
   soft edge, then eaten into by billows that ride up in the towers and out aloft. */
float dens(vec2 p, float blur){
  float ve = uMap.z/uMap.w, z = p.y, X = p.x - off(z), s = X < 0. ? -1. : 1., r = abs(X), sd = smoothstep(-34., 26., X), up = mix(1. - .86*uA.y, 1., sd), act = uA.w, t = uTime;
  float top = uB.y*mix(1. - .42*uA.y, 1., sd), ri = rin(z), w = wide(z), out_ = r - ri; if (z > top + 2.5) return 0.;
  vec2 q = vec2(p.x, z*ve)/170.; float lift = smoothstep(w + 24., w - 4., out_);
  float n = .60; if (blur < .5) n = mix(mix(bil(q - vec2(s*t*.0085, 0.)), bil(q - vec2(0., t*.0135)), lift), .60, blur*2.);
  float m = texture(uNoise, q*.45 + vec2(.3, .1) - vec2(0., t*.002)).r - .5;
  // the core: a ring of towers once there is an eye, one untidy clump before
  float inner = (out_ + m*7.)/4.5, wall = min(inner, (w*1.25 - out_)/12.), clump = (ri + w*.8 - r)/13.;
  float core = min(mix(clump, wall, uA.z), (top - z)/1.2 + m*2.); core = min(core, 1.6) - (1. - up*act)*1.35 - uC.w*mix(.75, .3, sd)*smoothstep(9., 4., z)*(1. - .5*uA.x);
  // the shield: deep beside the wall, thinning and sinking slightly outward
  float R = mix(uC.x, uC.y, sd), k = clamp((out_ - w*.4)/max(R, 1.), 0., 1.5), zt = top - .25 - 1.1*k + m*.9, thick = mix(8.4*mix(.5, 1., act*uC.z), .9, pow(min(k*1.15, 1.), .50));
  float shield = min(min((zt - z)/.8, (z - zt + thick)/1.5), mix(2., inner, uA.z)) - smoothstep(.80, 1.15, k)*2.4 - (1. - up*act)*1.15;
  // rainbands: towers further out that swell and fade as the spiral turns through the cut
  float band = -2.; for (int j = 0; j < 3; j++){ float f = float(j), a = swell(f, s), tb = min(mix(5., 12.4, a*uC.z)*(1. - .11*f), uB.y - 2.2) + m*2.6 + (textureLod(uNoise, vec2(p.x/150. - t*.0012, .63 + f*.21), 3.5).r - .5)*3., e = r - bandAt(f, s, z), wd = 14. + 10.*smoothstep(7.5, 1.5, z)*a + (e > 0. ? 20. : 5.)*smoothstep(tb - 2.6, tb - .5, z)*smoothstep(7., 10., tb); band = max(band, min((wd - abs(e) + m*13.)/8., (tb - z)/1.3) - (1. - smoothstep(.12, .58, a*uC.z*up*mix(.75, 1., uA.x)))*2.8); }
  float d = max(max(core, shield), band);
  // fair-weather cloud near the sea, and the low deck in the floor of the eye
  float puff = min((texture(uNoise, vec2(p.x/230. - t*.0014, .31)).r - .53)*9., min((z - .6)/.3, (1.7 + m*2.4 - z)/.6)); d = max(d, puff*mix(.45, .9, uC.z));
  if (r < ri + 6.) d = max(d, min((1.0 - z + m*1.6)/.6, (z - .3)/.25) + .1 - (1. - uA.z)*3.);
  return smoothstep(-1.5*blur, .62 + 1.5*blur, d - (1. - n)*1.32 + .44);
}
vec3 sky(float z){ vec3 c = mix(vec3(.50, .64, .74), vec3(.235, .43, .62), smoothstep(0., 5., z)); c = mix(c, vec3(.085, .215, .385), smoothstep(4., 11., z)); return mix(c, vec3(.016, .05, .105), smoothstep(10., 19., z)); }

void main(){
  vec2 f = gl_FragCoord.xy, p = vec2((f.x - uMap.x)*uMap.z, (f.y - uMap.y)*uMap.w); float ve = uMap.z/uMap.w, t = uTime, g = uA.x; vec3 c;
  float px = p.x, chop = sin(px*.9 + t*2.1 + sin(px*.31 - t)*2.)*.5 + sin(px*2.3 - t*3. + sin(px*.7))*.3; chop *= mix(.025, .085, g);
  float inland = smoothstep(uD.x - 3., uD.x + 3., px), ground = mix(chop, .18 + (texture(uNoise, vec2(px/190., .9)).r - .5)*.7, inland);
  if (p.y > ground){
    float z = p.y, X = p.x - off(z), r = abs(X), ri = rin(z), top = uB.y, s = sign(X);
    // sunlight reaching this point, through whatever cloud stands to its upper left
    float tau = 0., st = 2.6; vec2 L = normalize(vec2(-.60, .80)), a = p;
    for (int k = 0; k < 9; k++){ a += vec2(L.x, L.y/ve)*st; tau += dens(a, min(1., float(k)*.15))*st*.040; st *= 1.36; if (a.y > 18.) break; }
    float sun = exp(-tau);
    c = sky(z)*mix(.30, 1., mix(sun, 1., smoothstep(12., 17., z)*.5));
    // other cloud beyond the cut, soft with distance
    float far = texture(uNoise, vec2(px/420. - t*.0006, z*ve/330.)).r*.7 + texture(uNoise, vec2(px/240. - t*.0009, z*ve/240.)).g*.42;
    c = mix(c, mix(vec3(.20, .28, .37), vec3(.62, .70, .77), sun*.8)*mix(.8, 1.1, far), smoothstep(.55, .80, far + .16*smoothstep(8., 0., z))*smoothstep(11., 1., z)*.55);
    // the far side of the eyewall, turning, seen through the eye
    float x = X/max(ri, 1.), in_ = uA.z*smoothstep(1.24, 1.08, abs(x));
    if (in_ > .001){
      float an = asin(clamp(x, -.9999, .9999)), rim = top*mix(1. - .42*uA.y, 1., smoothstep(-1., .75, x)) - .3 - 1.6*uA.y + (texture(uNoise, vec2(an*.16 + t*.010, .4)).r - .5)*2.6;
      vec2 u = vec2(an*.050 + t*.006 - z*.0045, z*ve/330. + an*.012); float n = texture(uNoise, u).g*.55 + texture(uNoise, u*2.3).g*.3 + texture(uNoise, u*5.).a*.15, n2 = texture(uNoise, u + vec2(-.006, .009)).g*.55 + texture(uNoise, u*2.3 + vec2(-.012, .018)).g*.3 + .075;
      float lit = (.34 + .40*smoothstep(-1., .9, x))*(.30 + .95*smoothstep(-2., 14., z))*(1. + (n - n2)*1.15); vec3 w = mix(vec3(.17, .245, .34), vec3(1., .985, .955), clamp(lit*(.60 + .75*n), 0., 1.));
      in_ *= smoothstep(rim + .25, rim - .45, z + (n - .5)*1.6); c = mix(c, w, in_); c += vec3(.10, .04, .0)*in_*smoothstep(4., 9., z)*smoothstep(15., 10., z)*g;
    }
    // rain under the towers, leaning with the wind
    float side = mix(1. - .86*uA.y, 1., smoothstep(-34., 26., X)), w = wide(z), wet = smoothstep(-2., 7., r - ri)*smoothstep(w + 34., w - 6., r - ri)*side;
    for (int k = 0; k < 3; k++){ float fk = float(k); wet = max(wet, smoothstep(15., 5., abs(r - bandAt(fk, s, z)))*swell(fk, s)*uC.z*side*.85); }
    float sl = (px + z*(2.4 + 5.*g)*-s), streak = textureLod(uNoise, vec2(sl/210., z*.011 + t*.022), 0.).a*.55 + textureLod(uNoise, vec2(sl/90., z*.021 + t*.045), 0.).a*.45;
    c = mix(c, vec3(.36, .44, .52)*mix(.55, 1.05, sun), wet*uA.w*smoothstep(6.4, 3.8, z)*(.34 + .66*smoothstep(.36, .66, streak))*.84);
    float d = dens(p, 0.); if (d > .002){
      float relief = d - dens(p + vec2(L.x, L.y/ve)*5., 0.); vec3 amb = mix(vec3(.20, .275, .37), vec3(.47, .59, .745), smoothstep(0., 15., z));
      float grain = bil(vec2(px, z*ve)/95. - vec2(0., t*.02)); vec3 k = amb*(.55 + .30*grain) + vec3(1.04, .99, .925)*(.04 + .70*sun)*(.70 + .46*grain) + vec3(.22, .21, .19)*relief*(.3 + sun);
      c = mix(c, k, 1. - exp(-d*d*4.2 - d*.5));
    }
    float gust = g*smoothstep(ri + 70., ri, r)*smoothstep(ri*.5, ri, r); c = mix(c, vec3(.60, .68, .73)*mix(.5, 1., sun), smoothstep(.9, 0., z)*(.12 + .5*gust));   // haze and flying spray
    c = mix(c, vec3(.86, .90, .92)*mix(.55, 1., sun), smoothstep(.10, 0., z - ground)*(.18 + .6*gust)*(1. - inland));
  } else {
    // the sea, stretched far more than the air: about 150 m from top to bottom
    float w = clamp((ground - p.y)/uD.w, 0., 1.), stir = uB.w*exp(-pow((px + 12.)/80., 2.));
    float edge = mix(.56, .02, smoothstep(0., .8, stir)) + (texture(uNoise, vec2(px/380. - t*.0022, .5)).r - .5)*(.22 + .5*stir) + sin(px*.09 + t*.5)*.012;
    vec3 cold = mix(vec3(.030, .135, .235), vec3(.008, .035, .075), w), hot = mix(mix(vec3(.045, .30, .42), vec3(.02, .13, .24), smoothstep(.1, .9, w)), vec3(.98, .50, .24), uD.y*.62*exp(-w*7.5));   // blue water, glowing where its heat meets the air
   
    float shaft = texture(uNoise, vec2((px + w*26.)/120. + t*.004, .15 + t*.003)).r; c = mix(cold, hot, smoothstep(edge + .26, edge - .34, w)*.90)*(.72 + .5*shaft*exp(-w*2.)); c += vec3(.55, .62, .64)*exp(-w*46.)*.55 + vec3(.10, .16, .18)*exp(-w*6.)*shaft;
    vec3 soil = mix(vec3(.225, .18, .135), vec3(.07, .06, .055), sqrt(w))*(.75 + .5*texture(uNoise, vec2(px/150., w*.4)).g); soil = mix(soil, vec3(.17, .27, .11), smoothstep(.10, .04, w)); c = mix(c, soil, inland);
  }
  c = mix(c, c*c*(3. - 2.*c), .35); c = min(c, .82 + (c - .82)*.55); o = vec4(c + (hsh(f + 7.) - .5)/255., 1.)*uD.z;
}`;

export class Slice {
  constructor(stage) { this.stage = stage; this.mix = 0; this.goal = 1; this.t = 30; this.air = []; this.g = null; this.still = matchMedia('(prefers-reduced-motion: reduce)').matches; }
  /* The storm changes smoothly even when a slider jumps. */
  set(state, dt) { const n = geometry(state), k = this.g ? 1 - Math.exp(-dt / 420) : 1; this.g = this.g || n; for (const q in n) this.g[q] += (n[q] - this.g[q]) * k; }
  /* Where the picture sits: 17.6 km of air above the sea line, the rest of the frame below it. */
  _map() {
    const s = this.stage, f = s.frame, top = Math.max(6, f.y * (s.w < 900 ? 0.55 : 0.4)), sea = f.y + f.h * (s.w < 900 ? 0.84 : 0.83), half = f.w < 560 ? 128 : 172;
    this.m = { cx: f.x + f.w / 2, sea, kx: half / (f.w / 2), kz: 17.6 / (sea - top), half, deep: Math.max(24, f.y + f.h - sea + (s.w < 900 ? 0 : 40)) };
    return this.m;
  }
  px(x, z) { const m = this.m || this._map(); return { x: m.cx + x / m.kx, y: m.sea - z / m.kz, z: 1 }; }

  draw(dt) {
    const S = this.stage, G = S.globe, gl = G.gl; if (G.lost || !this.g) return;
    if (this._gl !== G.pShade) { this._gl = G.pShade; this.p = null; }                     // a rebuilt context needs a new program
    if (!this.p) this.p = G._finish(G._program(FRAG));
    const m = this._map(), d = G.dpr, H = G.canvas.height, g = this.g, { p, u } = this.p; this.t += (dt / 1000) * (this.still ? 0 : 0.6 + 0.9 * g.i);
    this.mix = clamp(this.mix + ((this.goal ? 1 : -1) * dt) / 520); const f = this.mix * this.mix * (3 - 2 * this.mix); if (f <= 0) return;
    gl.useProgram(p); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, G.canvas.width, H); gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.tNoise); gl.uniform1i(u.uNoise, 0);
    gl.uniform4f(u.uMap, m.cx * d, H - m.sea * d, m.kx / d, m.kz / d); gl.uniform1f(u.uTime, this.t);
    gl.uniform4f(u.uA, g.i, g.lop, g.eye, g.act); gl.uniform4f(u.uB, g.rm, g.top, g.tilt, g.cool); gl.uniform4f(u.uC, g.left, g.right, g.moist, g.dry);
    gl.uniform4f(u.uD, lerp(m.half * 1.6, -m.half * 1.6, g.land) + Math.max(0, (S.w - m.cx) / m.kx - m.half * 1.6 + 60) * Math.max(0, 1 - g.land * 6), g.heat, f, m.deep * m.kz);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND);
  }

  /* Rainband j on side s as the shader draws it: distance out (km) at height z, and how grown it is. */
  _band(j, s, z = 3.6) { const g = this.g, t = this.t; return { r: g.rm + 58 + j * 46 + 6 * Math.sin(t * 0.05 + j * 2.1 + s) + z * 1.1, a: 0.64 + 0.36 * Math.sin(t * 0.1 + j * 2.4 + s * 1.3) }; }

  // ---- parcels of air ------------------------------------------------------
  _new(a, first) {
    const g = this.g, m = this.m, x = Math.random(), s = Math.random() < 0.5 + 0.42 * g.lop ? 1 : -1; a.q = Math.random(); a.w = Math.random(); a.s = s; a.trail = []; a.age = 0; a.up = 0;
    a.kind = g.dry > 0.25 && x < 0.24 * g.dry ? 'dry' : g.eye > 0.4 && x > 0.88 ? 'eye' : x > 0.74 && g.moist > 0.35 ? 'band' : 'main';
    if (a.kind === 'eye') { a.r = (a.q - 0.5) * 1.1; a.z = lerp(4, g.top * (1 - 0.42 * g.lop) - 1.6, a.w); return a; }
    a.r = m.half * (1.02 + 0.3 * a.q) + 10; a.z = 0.16 + 0.75 * a.w; a.phase = 0;
    if (a.kind === 'dry') { a.s = Math.random() < 0.72 ? -1 : 1; a.z = 4 + 3.2 * a.w; }
    if (first) { a.r = lerp(g.rm + 30, a.r, Math.random()); }
    if (a.kind === 'band') { a.j = Math.floor(a.q * 2.99); a.k = (a.w - 0.5) * 12; const b = this._band(a.j, s); if (b.a * g.moist < 0.6 || (s < 0 && g.lop > 0.35)) a.kind = 'main'; else if (!first) a.r = Math.max(a.r, b.r + 40); }
    return a;
  }
  _move(a, dt) {
    const g = this.g, sec = dt / 1000, i = g.i, go = 0.55 + 0.45 * g.act; a.age += dt;
    if (a.kind === 'eye') { a.z -= sec * (0.35 + 0.5 * i); a.h = 1; if (a.z < 1.9 || g.eye < 0.3) return false; a.x = off(g, a.z) + a.r * rin(g, a.z); return true; }
    const s = a.s;
    if (a.kind === 'dry') {
      const lim = rin(g, a.z) + wide(g, a.z) * lerp(0.95, 0.5, g.dry); if (a.phase === 0) { a.r -= sec * 24; a.z -= sec * 0.10; if (a.r < lim) a.phase = 1; } else { a.r += sec * 4; a.z -= sec * 1.5; if (a.z < 0.3) return false; }
      a.x = off(g, a.z) + s * a.r; return g.dry > 0.1;
    }
    const top = topOf(g, s) - 0.9 - 1.5 * a.q;
    if (a.phase === 0) {
      a.r -= sec * (12 + 34 * i * (0.5 + 0.5 * smooth(150, 40, a.r))) * go; const lim = a.kind === 'band' ? this._band(a.j, s, 0).r + a.k : rin(g, 0) + 3 + a.q * wide(g, 0) * 0.62;
      if (a.r < lim) { a.phase = 1; a.z0 = a.z; }
    } else if (a.phase === 1) {
      a.z += sec * (1.1 + 2.7 * i) * go * (a.kind === 'band' ? 0.7 : 1); a.r = a.kind === 'band' ? this._band(a.j, s, a.z).r + a.k : rin(g, a.z) + 3 + a.q * wide(g, a.z) * 0.62; a.up = clamp(a.z / top);
      if (a.z > (a.kind === 'band' ? Math.min(lerp(5, 12.4, this._band(a.j, s).a * g.moist) * (1 - 0.11 * a.j), g.top - 2.2) - 1.8 : top)) a.phase = 2;
    } else { a.r += sec * (16 + 30 * i) * go; a.z -= sec * 0.06; a.out = (a.out || 0) + dt; if (a.r > Math.min((s > 0 ? g.right : g.left) + g.rm + 25, this.m.half * 1.5) || g.land > 0.8 && a.out > 1500) { a.out = 0; return false; } }
    a.x = off(g, a.z) + s * a.r; return true;
  }
  ink(c, dt) {
    if (!this.g || !this.m || this.mix < 0.05) { this.air = []; return; }
    const n = Math.round((this.stage.w < 900 ? 34 : 62) * (0.45 + 0.55 * this.g.act)), K = 15; dt = Math.min(dt, 60);
    while (this.air.length < n) this.air.push(this._new({}, true)); this.air.length = Math.min(this.air.length, n + 6);
    const m = this.m, lim = this.stage.frame, steps = this.still && !this._stilled ? 90 : this.still ? 0 : 1; this._stilled = this.still;
    c.lineCap = 'round'; c.lineJoin = 'round'; c.save(); c.beginPath(); c.rect(0, 0, this.stage.w, m.sea + 1); c.clip();
    for (const a of this.air) {
      for (let q = 0; q < steps; q++) { if (!this._move(a, dt)) { this._new(a); continue; } a.tick = (a.tick || 0) + dt; if (a.tick > 55 || !a.trail.length) { a.tick = 0; a.trail.push(a.x, a.z); if (a.trail.length > K * 2) a.trail.splice(0, 2); } }
      const T = a.trail, L = T.length / 2; if (L < 2) continue;
      // cool and pale over the sea far out, warming as it feeds, white in the cloud, ice-blue at the top
      const w = a.kind === 'dry' ? [226, 170, 98] : a.kind === 'eye' ? [255, 176, 120] : a.phase === 0 ? [lerp(255, 206, clamp((a.r - 40) / 130)), lerp(158, 228, clamp((a.r - 40) / 130)), lerp(66, 238, clamp((a.r - 40) / 130))] : a.phase === 1 ? [lerp(255, 236, a.up), lerp(158, 238, a.up), lerp(66, 255, a.up)] : [156, 206, 255];
      const fade = this.mix * Math.min(1, a.age / 500) * (a.phase === 2 ? Math.max(0, 1 - (a.r - 60) / (m.half * 1.35)) : a.kind === 'dry' && a.phase === 1 ? clamp(a.z / 2.5) : 1), rgb = w.map(Math.round).join();
      let q = this.px(T[0], T[1]);
      for (let k = 1; k < L; k++) { const e = this.px(T[k * 2], T[k * 2 + 1]); c.strokeStyle = `rgba(6,16,28,${0.28 * fade * k / L})`; c.lineWidth = 4.2; c.beginPath(); c.moveTo(q.x, q.y); c.lineTo(e.x, e.y); c.stroke(); c.strokeStyle = `rgba(${rgb},${0.95 * fade * (k / L) ** 1.3})`; c.lineWidth = 2; c.beginPath(); c.moveTo(q.x, q.y); c.lineTo(e.x, e.y); c.stroke(); if (k === L - 1) { const h = Math.atan2(e.y - q.y, e.x - q.x); c.save(); c.translate(e.x, e.y); c.rotate(h); c.fillStyle = `rgba(${rgb},${fade})`; c.beginPath(); c.moveTo(5, 0); c.lineTo(-3.5, 3.6); c.lineTo(-3.5, -3.6); c.fill(); c.restore(); } q = e; }
    }
    c.restore();
    c.save(); c.globalAlpha = this.mix * 0.9; c.font = '600 12px Archivo, sans-serif'; c.textBaseline = 'middle'; const x0 = lim.x + (this.stage.w < 900 ? 8 : 4);
    for (const z of [5, 10, 15]) { const y = this.px(0, z).y; if (y < lim.y + 6) continue; c.fillStyle = '#eef5faaa'; c.fillRect(x0, y - 0.5, 9, 1); c.fillStyle = '#eef5fad9'; c.fillText(`${z} km`, x0 + 14, y); }
    c.restore();
  }

  /* What the labels point at, or null when this storm has no such part. */
  part(id) {
    const g = this.g, m = this.m; if (!g || !m) return null; const R = (s, r, z) => this.px(off(g, z) + s * r, z), h = m.half;
    switch (id) {
      case 'eye': return g.eye > 0.45 ? this.px(off(g, 8), 8) : null;
      case 'wall': return g.eye > 0.35 && g.act > 0.45 ? R(1, rin(g, 6) + wide(g, 6) * 0.62, 6) : null;
      case 'tow': return g.eye <= 0.35 && g.act > 0.3 ? R(1, rin(g, 7) * 0.45, 7) : null;                  // before there is an eye
      case 'to': return g.i > 0.3 && g.land < 0.6 && this.stage.w > 899 ? R(-1, rin(g, 1.2) + 9, 1.5) : null;
      case 'from': return g.i > 0.3 && g.land < 0.6 && this.stage.w > 899 ? R(1, rin(g, 1.2) + 9, 1.5) : null;
      case 'in': return this.px(-h * 0.70, 0.55);
      case 'out': return R(1, Math.min(g.right * 0.62 + g.rm, h * 0.80), topOf(g, 1) - 1.9);
      case 'band': {                                                                                        // the tallest one in view, kept until it fades
        if (g.moist < 0.45 || g.i < 0.08) return null; const seen = (j) => this._band(j, 1).r / m.kx + m.cx < this.stage.frame.x + this.stage.frame.w - 60, up = (j) => (seen(j) ? this._band(j, 1).a : 0);
        if (this._bl == null || up(this._bl) < 0.5) this._bl = [0, 1, 2].reduce((a, j) => (up(j) > up(a) ? j : a), 0); return up(this._bl) > 0.42 ? R(1, this._band(this._bl, 1).r + 4, 3.6) : null;
      }
      case 'dry': return g.dry > 0.35 ? this.px(-h * 0.66, 5.2) : null;
      case 'warm': return g.land < 0.45 && g.cool < 0.42 && g.heat > 0.3 ? { ...this.px(h * 0.42, 0), y: m.sea + m.deep * 0.34 } : null;
      case 'cold': return g.land < 0.45 && g.cool >= 0.42 ? { ...this.px(-h * 0.05, 0), y: m.sea + m.deep * 0.42 } : null;
      default: return null;
    }
  }
}
