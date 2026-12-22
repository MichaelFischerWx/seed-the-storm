/* shaders.js — GLSL for the synthetic satellite.
 *
 * Three programs:
 *   NOISE   bakes one tileable RGBA noise tile at start-up
 *             R soft fBm · G convective "cauliflower" · B wispy ridges · A fine fBm
 *   CLOUD   writes cloud-top height + opacity + low cloud for every pixel
 *   SHADE   lights that field over the Earth (true colour) or converts it to
 *             brightness temperature (infrared), then adds the data layers
 *
 * Splitting CLOUD from SHADE is what makes the clouds read as solid: the shade
 * pass can difference neighbouring heights for relief and march toward the sun
 * for cast shadows without re-evaluating any noise.
 */

export const MAX_STORMS = 6;

export const VERT = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }`;

export const NOISE = `#version 300 es
precision highp float; out vec4 o; uniform float uN;
uvec3 h3(uvec3 v){ v = v*1664525u + 1013904223u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
  v ^= v >> 16u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; return v; }
vec2 hs(vec2 p, float per, float s){ p = mod(p, per); return vec2(h3(uvec3(uvec2(p), uint(s))).xy) / 4294967295.; }
float grad(vec2 p, float per, float s){
  vec2 i = floor(p), f = fract(p), u = f*f*f*(f*(f*6.-15.)+10.);
  float v[4];
  for (int k = 0; k < 4; k++){ vec2 c = vec2(k & 1, k >> 1); float a = 6.2831853 * hs(i + c, per, s).x;
    v[k] = dot(vec2(cos(a), sin(a)), f - c); }
  return mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y);
}
float fbm(vec2 p, float per, float s, int oct, float g){
  float a = .5, r = 0.; for (int k = 0; k < oct; k++){ r += a * grad(p, per, s + float(k)); p *= 2.; per *= 2.; a *= g; } return r;
}
float worley(vec2 p, float per, float s){
  vec2 i = floor(p), f = fract(p); float d = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ vec2 g = vec2(x, y);
    vec2 r = g + hs(i + g, per, s) - f; d = min(d, dot(r, r)); }
  return 1. - sqrt(d);
}
void main(){
  vec2 u = gl_FragCoord.xy / uN;
  float soft = .5 + 1.05 * fbm(u*4., 4., 1., 6, .5);
  vec2 w = vec2(fbm(u*8., 8., 21., 4, .5), fbm(u*8., 8., 31., 4, .5));
  float bil = .56*worley(u*8.+w*.9, 8., 41.) + .28*worley(u*18.+w*2., 18., 42.) + .16*worley(u*40.+w*3., 40., 43.);
  bil = smoothstep(.12, .86, bil);
  float r = 0., a = .55; vec2 q = u*5. + w*1.1; float per = 5.;
  for (int k = 0; k < 5; k++){ float n = 1. - abs(grad(q, per, 51.+float(k))*2.1); r += a*n*n; q *= 2.; per *= 2.; a *= .48; }
  float fine = .5 + 1.1 * fbm(u*20., 20., 61., 5, .58);
  o = clamp(vec4(soft, bil, r - .12, fine), 0., 1.);
}`;

/* Shared: pixel -> point on the unit sphere. The camera is orthographic (what a
   distant geostationary imager sees); uRot's columns are east / north / out. */
const VIEW = `
uniform vec4 uView;      // centre x, centre y, globe radius (all px), px per css px
uniform mat3 uRot;
uniform vec2 uOrg;       // viewport origin (px)
const float TAU = 6.2831853, DEG = 57.29578;
vec3 toSphere(vec2 frag, out float r2){
  vec2 p = (frag - uOrg - uView.xy) / uView.z; r2 = dot(p, p);
  return uRot * vec3(p, sqrt(max(0., 1. - r2)));
}
vec2 lonlat(vec3 P){ return vec2(atan(P.y, P.x), asin(clamp(P.z, -1., 1.))) * DEG; }
`;

export const CLOUD = `#version 300 es
precision highp float; precision highp sampler3D;
layout(location=0) out vec4 o;      // height 0..1 (≈17 km), opacity, low-cloud opacity, fine texture
${VIEW}
uniform sampler2D uNoise;
uniform sampler3D uEnv, uAir;       // steering u, v, vorticity ; shear u, v, humidity (x lon, y lat, z day)
uniform vec4 uEnvT;                 // z coord, has-env, unused, unused
uniform sampler2D uCoast;
uniform float uTime, uClouds, uDetail;
uniform int uCount;
uniform vec3 uC[${MAX_STORMS}], uE[${MAX_STORMS}], uN[${MAX_STORMS}];
uniform vec4 uA[${MAX_STORMS}];     // V01, organisation, eye radius (deg), eye clarity
uniform vec4 uB[${MAX_STORMS}];     // shear displacement xy (deg), shear amount, life
uniform vec4 uK[${MAX_STORMS}];     // rotation clock, band spin, size, seed
uniform vec4 uD[${MAX_STORMS}];     // CDO radius (deg), band strength, decay, extratropical
uniform vec4 uR[${MAX_STORMS}];     // second eyewall: strength, radius (deg), how much of the first is left

float px;                           // degrees per pixel at this fragment
vec4 nz(vec2 p, float f){ return textureLod(uNoise, p*f, clamp(log2(f*px*512.) + .35, 0., 9.)); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec2 h2(float n){ return fract(sin(vec2(n*12.9898, n*78.233)) * 43758.5453); }

/* ---- one tropical cyclone, in storm-centred degrees ---------------------- */
vec4 cyclone(vec2 p0, int i, out float inf){
  vec4 A = uA[i], B = uB[i], K = uK[i], D = uD[i];
  float V = A.x, org = A.y, size = K.z, seed = K.w, decay = D.z, et = D.w;
  px /= size;
  vec2 pl = p0 / size;                              // low-level centre
  float rl = length(pl);
  // Shear leans the cloud tops downshear while the surface centre lags behind.
  vec2 pu = pl - B.xy * smoothstep(.1, 1.4, rl + .75);
  pu.y *= 1. + et*.35; pu.x *= 1. - et*.18;
  float ru = length(pu);
  float ang = atan(pl.y, pl.x), anu = atan(pu.y, pu.x);

  // --- flow-map: noise is born round, then wound up by differential rotation
  vec4 a1 = vec4(0.), a2 = a1, a3 = a1; float ww = 0.;
  float w = mix(.30, 1., org) / (1. + pow(rl/.95, 1.45));
  const float T = 5.2;
  for (int k = 0; k < 2; k++){
    float c = K.x/T + float(k)*.5, f = fract(c), id = floor(c) + float(k)*17. + seed*7.;
    float wt = 1. - abs(2.*f - 1.); wt = wt*wt*(3.-2.*wt); ww += wt*wt;
    vec2 q = rot(-w*(f*T + .35)) * pl * (1.04 - .09*f) ;
    a1 += wt*(nz(q + h2(id)*9., .085) - .5);
    a2 += wt*(nz(q + h2(id+3.)*9., .27) - .5);
    a3 += wt*(nz(q + h2(id+5.)*9., .95) - .5);
  }
  float iw = 1./sqrt(ww); a1 = a1*iw + .5; a2 = a2*iw + .5; a3 = a3*iw + .5;
  float conv = clamp(.52*a2.g + .20*a3.g + .36*a1.g - .04, 0., 1.);

  // Convection favours the downshear-left quadrant once shear is felt.
  vec2 sd = B.xy + vec2(1e-4, 0.); sd = normalize(sd); vec2 dsl = normalize(sd + vec2(-sd.y, sd.x)*.75);
  float az = dot(pl/(rl + 1e-3), dsl);
  float asy = mix(1., smoothstep(-.75, .55, az + (a1.r-.5)*.9), clamp(B.z*(1.25 - .55*V), 0., 1.) * smoothstep(0., .5, rl));

  // --- central dense overcast
  float rc = D.x;
  float ragged = mix(1.15, .20, org) + B.z*.45 + decay*.7;
  float e = ru/rc + ((a1.r-.5)*1.5 + (a2.r-.5)*.8) * ragged;
  float cdo = 1. - smoothstep(.62, 1.12, e);
  float clump = smoothstep(.50, .70, a1.g*.50 + a1.r*.50 + .16*V);           // young storms are separate clusters
  cdo *= mix(clump, 1., smoothstep(.25, .8, org)) * mix(1., asy, .85);
  cdo *= 1. - decay * smoothstep(.25, .65, a1.r + a2.g*.35);                 // decays into tatters
  float top = mix(.79, .935, smoothstep(.12, .92, V)) - .17*smoothstep(.30, 1.05, ru/rc);
  top += (conv-.45) * mix(.30, .11, org);

  // --- eye and eyewall
  float re = A.z, sym = smoothstep(.45, .85, V);
  float er = rl + (a2.r-.5)*re*mix(.9, .28, sym) + (a3.r-.5)*re*.18;
  float hole = 1. - smoothstep(re*.70, re*1.22, er);
  float wall = exp(-pow((rl - re*1.75)/(re*.85), 2.)) * smoothstep(.35, .7, V);
  vec4 Q = uR[i];
  top += wall*.065*mix(1., asy, .6)*mix(1., Q.z, Q.x);
  // Eyewall replacement: a second ring closes in, with a clearer moat inside it.
  if (Q.x > .002){
    float rq = rl*(1. + .07*sin(ang*2. - K.x*.5 + seed*9.)) + (a2.r-.5)*.34 + (a3.r-.5)*.10, w1 = re*1.75;
    float patchy = mix(1., smoothstep(-.9, .5, sin(ang + K.x*.35 + seed*20.) + (a1.g-.5)*2.4), .6);   // rarely a full circle
    float ring = exp(-pow((rq - Q.y)/.20, 2.));
    float gap = smoothstep(w1*1.15, w1*1.15 + .18, rq) * (1. - smoothstep(Q.y - .36, Q.y - .16, rq));
    top += Q.x*(ring*.055 - gap*patchy*(.10 + .16*(1.-conv))); cdo *= 1. - Q.x*gap*patchy*(.35 + .5*(1.-conv));
  }
  float moat = exp(-pow((rl - rc*.92)/(rc*.16), 2.)) * smoothstep(.55, .9, V) * .30;
  cdo *= 1. - moat*(1.-conv)*1.2;

  // --- spiral rainbands (log spiral: inward as you turn counter-clockwise)
  float L = log(rl + .16);
  float ph = ang + 3.7*L - K.y + seed*6.;
  float wob = (a1.r-.5)*2.6 + (a2.r-.5)*1.1;
  float two = .5 + .5*cos(2.*ph + wob*1.3), one = .5 + .5*cos(ph + 1.1 + wob*.8);
  float bnd = pow(two, 2.2)*(.45 + .75*one);
  float env = smoothstep(rc*.50, rc*1.05, rl) * (1. - smoothstep(rc*1.1 + .4, rc*1.45 + 2.2, rl));
  float bs = bnd*env*D.y*mix(1., asy, .9)*(1.-decay*.7);
  bs = mix(bs*.45 + .42*env*smoothstep(.55, .78, a1.g*.6 + a1.b*.4), bs, smoothstep(0., .5, org));   // loose blobs before bands
  float bandO = smoothstep(.17, .50, bs*(.10 + 1.45*conv));
  float bandH = .40 + .37*smoothstep(.22, .95, conv*.95 + bs*.25 + (a3.a-.5)*.5);

  // --- cirrus outflow: thin filaments drawn out anticyclonically
  float Lu = log(ru + .3);
  float cu = (anu + .85*Lu)/TAU;
  float fib = textureLod(uNoise, vec2(cu*3., Lu*.33 - K.x*.012 + seed), clamp(log2(px*170./(ru+.3)), 0., 9.)).b;
  float fib2 = textureLod(uNoise, vec2(cu*8., Lu*.6 - K.x*.02 + seed*3.), clamp(log2(px*420./(ru+.3)), 0., 9.)).r;
  float out1 = ru/rc + (a1.r-.5)*1.1 + (fib2-.5)*.7;
  float down = dot(pu/(ru+1e-3), sd)*B.z;                                   // shear smears the shield downwind
  float cir = (1. - smoothstep(.75, 1.95 + .7*down, out1)) * mix(.35, 1., org) * (1.-decay*.75);
  float cirO = cir * smoothstep(.12, .75, fib*.85 + (1.6-out1)*.42) * .82;
  cirO *= mix(mix(.4, 1., asy), 1., .35);

  // --- low cloud: inflow cumulus streets, and the swirl on the eye's floor
  float street = smoothstep(.56, .84, a2.g*.40 + a3.g*.60 + .30*two*org - .12);
  float low = street * pow(1. - smoothstep(rc*.8, rc + 3.9, rl + (a1.b-.4)*3.2), 1.4) * .85;
  low = max(low, exp(-rl*rl/(.5+rc*.4)) * smoothstep(.40, .74, a2.r*.42 + a3.g*.25 + two*.36) * .8 * (1.-decay*.65));

  // --- composite, top down
  float hi = 1. - (1. - cdo)*(1. - bandO);
  float H = mix(bandH, top, cdo/(cdo + bandO*(1.-cdo) + 1e-4));
  float op = 1. - (1. - hi)*(1. - cirO);
  H = mix(.70 + .08*fib, H, hi/(op + 1e-4));
  // Carve the eye. At hurricane strength it clears; before that it is a dimple.
  float clr = A.w * hole;
  op = mix(op, op*.03, clr);
  H = mix(H, .12, clr*.92);
  float dim = hole * smoothstep(.36, .55, V) * (1. - A.w);
  H -= dim*.22; op *= 1. - dim*.25;
  low = mix(low, smoothstep(.40, .75, a3.r*.55 + a2.g*.45)*.55, clr);

  inf = (1. - smoothstep(rc*1.0 + .8, rc*1.3 + 3.2, rl)) * smoothstep(0., .5, org + .25) * B.w;
  float life = B.w;
  px *= size;
  return vec4(clamp(H, 0., 1.), clamp(op*life, 0., 1.), clamp(low*life, 0., 1.), conv);
}

/* ---- everything else in the sky ------------------------------------------ */
vec4 background(vec3 P, vec2 ll, float X){
  float lat = ll.y, cl = max(.25, cos(lat/DEG));
  vec2 uv = vec2((ll.x + 180.)/360., (60.5 - lat)/61.);
  float inBand = smoothstep(-12., 2., lat) * (1. - smoothstep(58., 64., lat));
  vec3 et = vec3(uv.x + .5/180., clamp((61. - lat)/62., .02, .98), uEnvT.x);
  vec4 E = texture(uEnv, et);
  vec2 wind = mix(vec2(-5., 0.), E.rg*102. - 51.2, uEnvT.y*inBand);
  float vort = mix(.5, E.b, uEnvT.y*inBand);
  // Flow-map again: cloud drifts with the real steering wind, two phases blended.
  vec2 p = vec2(X*cl, lat);
  vec4 a = vec4(0.), b = a, c = a; float ww = 0.;
  for (int k = 0; k < 2; k++){
    float t = uTime/14. + float(k)*.5, f = fract(t), id = floor(t) + float(k)*13.;
    float wt = 1. - abs(2.*f - 1.); ww += wt*wt;
    vec2 q = p - wind*(f - .5)*.30 + h2(id)*0.;
    a += wt*(nz(q + 3.7*float(k), .022) - .5);
    b += wt*(nz(q*vec2(1., 1.25) + 7.1*float(k), .075) - .5);
    c += wt*(nz(mat2(.8,.6,-.6,.8)*q + 1.3*float(k), .81) - .5);
  }
  float iw = 1./sqrt(ww); a = a*iw + .5; b = b*iw + .5; c = c*iw + .5;
  // Humidity 3-6 km up, from the same data the storms feel: moist air fills with
  // cloud and dry air stays clear, so the sky itself is worth reading.
  float rh = mix(.6, texture(uAir, et).b*1.02, uEnvT.y*inBand);
  float wet = smoothstep(.40, .82, rh);
  // Mid-latitude weather rides the troughs (cyclonic vorticity) in the real flow.
  float mid = smoothstep(24., 40., abs(lat));
  float syn = mid * smoothstep(.50, .74, vort + (rh-.55)*.35 + (a.r-.5)*.42 + (b.b-.5)*.22);
  // Deep-tropical convergence zone: scattered clusters near 6-10 N.
  float itcz = exp(-pow((lat - 7.5 - 2.5*sin(ll.x/23.))/4.2, 2.));
  itcz = mix(itcz, max(itcz*.30, (1. - smoothstep(16., 29., abs(lat)))*.95) * smoothstep(.50, .82, rh), uEnvT.y*inBand);
  float deep = itcz * smoothstep(.62, .84, a.g*.34 + b.g*.38 + c.g*.10 + .13*itcz + (a.r-.5)*1.1 + (vort-.5)*.5);
  float hiO = clamp(max(syn*(.45 + .75*b.b), deep*(.30 + .85*b.r)), 0., 1.);
  float cirrus = smoothstep(.62, .95, b.b*.7 + a.r*.45) * .30 * (.35 + mid) * mix(.35, 1.25, wet);
  float H = mix(.60, .60 + .30*b.g*c.g + .10*deep, deep) + syn*.06*(c.r-.5);
  float op = 1. - (1.-hiO)*(1.-cirrus);
  float land = smoothstep(.5, .56, textureLod(uCoast, vec2((ll.x+180.)/360., (90.-lat)/180.), 1.).r);
  // Trade cumulus and stratocumulus decks.
  float patchy = smoothstep(.34, .74, a.r + (vort-.5)*.7*mid);
  float cu = smoothstep(.60, .92, c.a*.42 + c.g*.36 + b.a*.30 + (a.r-.5)*.62 - .06) * (.4 + .6*patchy) * (1. - land*.55);
  float sc = smoothstep(.50, .78, a.b*.6 + b.r*.5) * mid * .55;
  float low = clamp(max(cu*.95, sc*(.45 + .6*c.g)), 0., 1.);
  float arid = land * smoothstep(12., 20., lat) * (1.-smoothstep(32., 38., lat)) * smoothstep(-20., -8., ll.x) * (1.-smoothstep(58., 72., ll.x));
  float k = uClouds * (1. - arid*.92);
  return vec4(H, op*k, low*k, c.g);
}

void main(){
  float r2; vec3 P = toSphere(gl_FragCoord.xy, r2);
  if (r2 > 1.0) { o = vec4(0.); return; }
  float mu = sqrt(max(1e-3, 1. - r2));
  px = DEG / uView.z;
  vec4 s = vec4(0.); float hide = 0.; bool any = false;
  for (int i = 0; i < uCount; i++){
    float d = dot(P, uC[i]); if (d < .955) continue;           // ~17 deg reach
    vec2 q = vec2(dot(P, uE[i]), dot(P, uN[i])) * DEG;
    float inf; vec4 c = cyclone(q, i, inf);
    float k = c.g*(1. - s.g);                                  // later storms slide underneath
    s.r = max(s.r*step(.001, s.g), mix(s.r, c.r, c.g > s.g ? 1. : 0.)); s.g += k; s.b = max(s.b, c.b); s.a = mix(s.a, c.a, any ? .5 : 1.);
    hide = max(hide, inf); any = true;
  }
  vec4 b = vec4(0.);
  if (uClouds > .001) { px /= mix(1., mu, .5); vec2 ll = lonlat(P); b = background(P, ll, ll.x);
    float sm = .5*smoothstep(168., 180., abs(ll.x));           // cross-fade the date-line seam
    if (sm > 0.) b = mix(b, background(P, ll, ll.x - sign(ll.x)*360.), sm);
    b.gb *= 1. - hide*vec2(.96, .62); }
  float op = 1. - (1.-s.g)*(1.-b.g);
  float H = op > .001 ? mix(b.r, s.r, s.g/(s.g + b.g*(1.-s.g) + 1e-4)) : 0.;
  o = vec4(H, op, max(s.b, b.b), any ? mix(b.a, s.a, max(hide, s.g)) : b.a);
}`;

export const SHADE = `#version 300 es
precision highp float; precision highp sampler3D;
out vec4 o;
${VIEW}
uniform sampler2D uCloud, uDay, uNight, uCoast, uNoise, uMpi;
uniform sampler3D uEnv, uAir;
uniform vec4 uEnvT;
uniform vec2 uCloudRes, uCloudOrg; uniform float uCloudScale;
uniform float uIR, uLayer, uLayerMix, uDim, uGrid, uRound, uFade, uNightAmt, uTime;
uniform vec2 uSize; uniform vec3 uSun;            // sun direction in view space
vec4 cl(vec2 f){ return texture(uCloud, clamp((f - uOrg)*uCloudScale + uCloudOrg, uCloudOrg + .5, uCloudOrg + uCloudRes - .5) / vec2(textureSize(uCloud, 0))); }

/* Enhanced infrared: grey for warm scenes, colour below -30 C (NHC-style). */
vec3 irColor(float c){
  vec3 g = vec3(clamp((28. - c)/66., 0., 1.)); g = mix(vec3(.035), vec3(.80), pow(g, vec3(.95)));
  vec3 k = g;
  k = mix(k, vec3(.10,.50,.86), smoothstep(-29., -33., c));
  k = mix(k, vec3(.05,.17,.55), smoothstep(-33., -43., c));
  k = mix(k, vec3(.06,.62,.28), smoothstep(-43., -50., c));
  k = mix(k, vec3(.96,.90,.16), smoothstep(-52., -60., c));
  k = mix(k, vec3(.93,.16,.08), smoothstep(-61., -68., c));
  k = mix(k, vec3(.20,.02,.04), smoothstep(-69., -75., c));
  k = mix(k, vec3(.93), smoothstep(-77., -84., c));
  return k;
}
vec3 shearRamp(float kt){                         // calm teal -> neutral -> hostile magenta
  vec3 k = mix(vec3(.02,.55,.56), vec3(.16,.70,.62), smoothstep(0., 10., kt));
  k = mix(k, vec3(.86,.84,.72), smoothstep(10., 20., kt));
  k = mix(k, vec3(.95,.45,.36), smoothstep(20., 30., kt));
  return mix(k, vec3(.62,.07,.35), smoothstep(30., 46., kt));
}
vec3 heatRamp(float v){                           // cold indigo -> hot pale gold
  vec3 k = mix(vec3(.08,.09,.30), vec3(.25,.14,.47), smoothstep(30., 75., v));
  k = mix(k, vec3(.62,.15,.45), smoothstep(75., 108., v));
  k = mix(k, vec3(.90,.33,.26), smoothstep(108., 132., v));
  k = mix(k, vec3(.98,.64,.22), smoothstep(132., 152., v));
  return mix(k, vec3(1.,.94,.66), smoothstep(152., 176., v));
}
vec3 airRamp(float rh){                           // dry sand -> pale -> moist blue
  vec3 k = mix(vec3(.50,.25,.10), vec3(.85,.62,.36), smoothstep(20., 40., rh));
  k = mix(k, vec3(.90,.88,.78), smoothstep(40., 55., rh));
  k = mix(k, vec3(.38,.68,.76), smoothstep(55., 70., rh));
  return mix(k, vec3(.05,.33,.56), smoothstep(70., 88., rh));
}
/* The air bytes with B-spline interpolation (4 taps), so 2-degree data contours
 * as smooth curves. Returns shear u, v (m/s) and humidity (%). */
vec3 air(vec2 ll, float z){
  vec2 n = vec2(180., 31.), p = vec2((ll.x + 180.)/360. + .5/180., clamp((61. - ll.y)/62., .017, .983))*n - .5, i = floor(p), f = p - i;
  vec2 w0 = (1.-f)*(1.-f)*(1.-f)/6., w3 = f*f*f/6., w1 = (4. - 6.*f*f + 3.*f*f*f)/6., w2 = 1.-w0-w1-w3;
  vec2 g0 = w0+w1, g1 = w2+w3, a = (i - .5 + w1/g0)/n, b = (i + 1.5 + w3/g1)/n;
  vec3 v = g0.y*(g0.x*texture(uAir, vec3(a, z)).rgb + g1.x*texture(uAir, vec3(b.x, a.y, z)).rgb)
         + g1.y*(g0.x*texture(uAir, vec3(a.x, b.y, z)).rgb + g1.x*texture(uAir, vec3(b, z)).rgb);
  return v*255.*vec3(.5,.5,.4) - vec3(64.,64.,0.);
}
float iso(float v, float step_, float w){ float f = abs(fract(v/step_ - .5) - .5)*step_; return 1. - smoothstep(0., w, f/max(1e-4, fwidth(v))); }

void main(){
  vec2 f = gl_FragCoord.xy; float r2; vec3 P = toSphere(f, r2);
  float R = uView.z, dpr = uView.w, r = sqrt(r2);
  vec2 v = (f - uOrg - uView.xy)/R;
  float mask = 1.;
  if (uRound > 0.){ vec2 q = abs(f - uOrg - uSize*.5) - uSize*.5 + uRound; mask = 1. - smoothstep(-.7, .7, length(max(q, 0.)) - uRound); }

  // --- space and the thin blue line
  float edge = (r - 1.)*R;
  float limbLit = .35 + .65*smoothstep(-.6, .7, dot(normalize(v + 1e-5), uSun.xy));
  vec3 space = vec3(.010,.017,.030);
  float hal = exp(-max(0., r - 1.)*38.);
  space += vec3(.16,.42,.86)*hal*hal*.75*limbLit + vec3(.05,.13,.30)*hal*.30*limbLit;
  vec2 sc = f/(dpr*11.), sg = floor(sc); vec3 st = fract(sin(dot(sg, vec2(12.98, 78.23)))*vec3(43758.5, 9171.3, 2617.7));
  float starR = length(fract(sc) - .2 - .6*st.yz)*11.;
  space += vec3(.62,.70,.84)*step(.982, st.x)*(.25 + .75*st.y*st.z)*exp(-starR*starR*1.6)*smoothstep(1.02, 1.1, r);
  if (edge > 1.){ o = vec4(space*uFade, 1.)*mask; return; }

  vec2 ll = lonlat(P);
  vec2 eq = vec2((ll.x + 180.)/360., (90. - ll.y)/180.);
  float mu = sqrt(max(0., 1. - r2));
  float lod = max(0., log2(4096./(TAU*R)) );
  float coast = textureLod(uCoast, eq, max(0., lod-.5)).r - .5;             // + land
  float cpx = coast*2.*12.*(TAU*R/4096.);                                     // px from shore
  float land = smoothstep(-.7, .7, cpx/dpr*1.4);

  // --- surface
  vec3 day = textureLod(uDay, eq, lod).rgb; day *= day;                      // cheap linearise
  vec3 sea = vec3(.006,.028,.060) + day/(1. + 5.*day.b)*vec3(.50,.85,.80);
  float shelf = smoothstep(-22., 0., cpx/(TAU*R/4096.)) * (1.-land);
  sea += vec3(.0,.020,.026)*shelf*shelf;
  vec3 ground = day*1.55 + vec3(.006,.010,.016);
  vec3 col = mix(sea, ground, land);
  float glint = pow(max(0., dot(normalize(uSun + vec3(0.,0.,1.)), vec3(v, mu))), 90.);
  col += vec3(.55,.60,.58)*glint*(1.-land)*.10;

  // --- clouds
  vec4 c = cl(f);
  float h1 = dpr*1.15;
  vec4 cx = cl(f + vec2(h1,0.)), cy = cl(f + vec2(0.,h1)), cx2 = cl(f - vec2(h1,0.)), cy2 = cl(f - vec2(0.,h1));
  // relief is height x opacity so cloud edges roll off instead of cutting
  #define TOP(q) ((q).r*(q).g + .16*(q).b*(1.-(q).g) + .035*((q).a-.5)*(q).g)
  float kmPx = 6371./R;
  float slope = clamp(22./kmPx/dpr, 1.6, 5.5);
  float h2 = dpr*3.6;
  vec2 g1 = vec2(TOP(cx2)-TOP(cx), TOP(cy2)-TOP(cy));
  vec4 ex = cl(f + vec2(h2,0.)), ey = cl(f + vec2(0.,h2)), ex2 = cl(f - vec2(h2,0.)), ey2 = cl(f - vec2(0.,h2));
  vec2 g2 = vec2(TOP(ex2)-TOP(ex), TOP(ey2)-TOP(ey));
  vec2 g = g1*.55 + g2*.42;
  g /= 1. + 3.2*length(g);                                                   // keep steep edges from blowing out
  vec3 n = normalize(vec3(g*slope, 1.));
  float lam = dot(n, uSun);
  float t0 = TOP(c), sh = 0.;
  vec2 sd = normalize(uSun.xy)*dpr;
  for (int i = 1; i <= 7; i++){ float d = float(i)*float(i)*.42 + 1.2; vec4 q = cl(f + sd*d); sh = max(sh, (TOP(q) - t0 - d*.017)*(1. - float(i)/9.)); }
  sh = smoothstep(.0, .24, sh);
  float dl = clamp(lam*1.18 + .10, 0., 1.25);
  float lit = mix(dl, dl*.45, sh);
  vec3 white = mix(vec3(.30,.38,.52), vec3(1.0,.975,.94), smoothstep(.08, 1.02, lit));
  float body = smoothstep(.02, .95, c.g);
  vec3 hiC = white * mix(.74, 1.03, smoothstep(.45, .98, c.r));
  col *= 1. - .55*sh*(1.-body);
  float lowO = c.b*(.80 - .30*uIR);
  vec3 lowC = mix(vec3(.34,.42,.54), vec3(.90,.92,.94), smoothstep(.1, .95, lit)) * .92;
  vec3 vis = mix(col, lowC*lowC, lowO*.88);
  vis = mix(vis, hiC*hiC, clamp(body*1.04, 0., 1.));
  // day side, haze and limb darkening
  float sunUp = smoothstep(-.12, .40, dot(vec3(v, mu), uSun));
  sunUp = mix(1., sunUp, uNightAmt);
  vec3 lights = textureLod(uNight, eq, max(0., lod - 1.)).rrr*vec3(1.,.72,.38);
  vis = vis*mix(.018, 1., sunUp) + lights*lights*(1.-sunUp)*(1.-body)*1.3 + hiC*body*(1.-sunUp)*vec3(.010,.016,.030);
  float haze = pow(1.-mu, 2.6);
  vis = mix(vis, vec3(.16,.34,.62)*mix(.10, 1., sunUp), haze*.62);
  vis = sqrt(max(vis, 0.));                                                   // back to display space
  vis = mix(vec3(dot(vis, vec3(.3,.55,.15))), vis, 1.08);

  // --- infrared
  float absLat = abs(ll.y);
  float sfc = mix(27. - .010*absLat*absLat, 25. - .012*absLat*absLat, land);
  sfc -= c.b*mix(6., 9., c.a);
  float cold = 24. - 109.*c.r - (c.a - .5)*7.*smoothstep(.35,.9,c.g);
  float bt = mix(sfc, cold, pow(c.g, 1.15));
  vec3 ir = irColor(bt);
  ir = mix(ir, vec3(.62,.66,.70), (1.-smoothstep(.4, 1.3, abs(cpx)/dpr))*.45*(1.-body*.6));
  ir *= mix(1., .55, pow(1.-mu, 3.));
  col = mix(vis, ir, uIR);

  // --- data layers
  if (uLayer > .5 && uLayerMix > .001){
    float band = smoothstep(-.6, 1.2, ll.y)*(1.-smoothstep(58.5, 60., ll.y));
    vec3 lc; float a = .78, val;
    if (uLayer < 1.5){
      val = length(air(ll, uEnvT.x).xy)*1.94384;
      lc = shearRamp(val); lc = mix(lc, vec3(1.), iso(val, 10., 1.3*dpr)*.30*(1.-step(57., val)));
    } else if (uLayer > 2.5){
      val = air(ll, uEnvT.x).z;
      lc = airRamp(val); lc = mix(lc, vec3(1.), iso(val, 20., 1.3*dpr)*.26);
    } else {
      val = texture(uMpi, vec2(eq.x + .5/360., clamp((60.5-ll.y)/61., .008, .992))).r*200.;
      lc = heatRamp(val); lc = mix(lc, vec3(1.), iso(val, 20., 1.3*dpr)*.24*step(8., val)); a *= 1.-land;
    }
    float lum = dot(col, vec3(.33));
    vec3 under = mix(vec3(lum)*.55, vec3(lum), .5);
    vec3 mixd = lc*(.62 + .55*lum) ;
    col = mix(col, mix(under, mixd, a), uLayerMix*band);
    col = mix(col, mix(vec3(.07,.09,.12), vec3(.16,.18,.20), dot(day, vec3(1.)))+lum*.22, uLayerMix*land*(uLayer > 1.5 && uLayer < 2.5 ? .88 : .55));
    float shore = 1.-smoothstep(.3, 1.5, abs(cpx)/dpr);
    col = mix(col, vec3(.94,.97,1.), shore*uLayerMix*.65);
  }
  if (uGrid > 0.){
    vec2 g = abs(fract(ll/10. - .5) - .5)*10.*R/DEG; g.x *= max(.1, cos(ll.y/DEG));
    col = mix(col, vec3(.75,.85,.95), (1.-smoothstep(.0, .9*dpr, min(g.x, g.y)))*uGrid*mu);
  }
  col *= uDim;
  float aa = smoothstep(1., -1., edge);
  col = mix(space, col, aa);
  col += (fract(sin(dot(f, vec2(12.9898,78.233)))*43758.5453) - .5)/255.;
  o = vec4(col*uFade, 1.)*mask;
}`;
