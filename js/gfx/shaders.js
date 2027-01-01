/* shaders.js — GLSL for the satellite view.
 *
 *   NOISE   bakes one tileable RGBA noise tile at start-up
 *   PACK    combines a visible and an infrared picture into one two-channel texture
 *   CLOUD   writes cloud-top height + brightness for every pixel
 *   SHADE   lights that field over the Earth (true colour) or converts it to
 *           brightness temperature (infrared), then adds the data layers
 *
 * The cloud itself is real: "plates" cut from NOAA GOES scenes of storms at each
 * stage of life, and an ocean-wide sky from storm-free days (see
 * migrate/build_clouds.py). The simulation decides which plates are showing, how
 * they are blended, which way they lean, how wide the eye is, how fast they turn
 * and when they fall apart. The humidity and wind data arrange the sky.
 *
 * Splitting CLOUD from SHADE lets the shade pass difference neighbouring heights
 * for relief and march toward the sun for cast shadows with single fetches.
 */

export const MAX_STORMS = 6;

export const VERT = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }`;

export const NOISE = `#version 300 es
precision highp float; precision highp int; out vec4 o; uniform float uN;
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

/* Shared: pixel -> point on the unit sphere, in view space (x right, y up, z out of
   the page at the aim point; uRot's columns are those axes on the globe). The map is
   orthographic, which is what a distant geostationary imager sees. The TILT build
   leans the camera over and brings it close, like a window seat on a space station. */
const VIEW = `
uniform vec4 uView;      // aim point x, y, globe radius (all px), px per css px
uniform mat3 uRot;
uniform vec2 uOrg;       // viewport origin (px)
const float TAU = 6.2831853, DEG = 57.29578;
#ifdef TILT
uniform vec4 uTilt;      // cos, sin of the lean; 1 / camera distance; height of the tallest cloud (all in Earth radii)
void ray(vec2 frag, out vec3 ro, out vec3 rd){
  vec3 a = vec3((frag - uOrg - uView.xy)/uView.z, 0.), d = normalize(vec3(a.xy*uTilt.z, -1.));
  ro = vec3(a.x, uTilt.x*a.y, uTilt.y*a.y + 1.); rd = vec3(d.x, uTilt.x*d.y - uTilt.y*d.z, uTilt.y*d.y + uTilt.x*d.z);
}
vec3 lean(vec3 g){ g.z -= 1.; return vec3(g.x, uTilt.x*g.y + uTilt.y*g.z, 1. - uTilt.z*(uTilt.x*g.z - uTilt.y*g.y)); }   // z is now the relative distance
vec2 toScreen(vec3 g){ g = lean(g); return uOrg + uView.xy + uView.z*g.xy/g.z; }
#else
void ray(vec2 frag, out vec3 ro, out vec3 rd){ ro = vec3((frag - uOrg - uView.xy)/uView.z, 0.); rd = vec3(0., 0., -1.); }
#endif
/* r2: squared miss distance of the line of sight from the centre of the Earth. */
vec3 toEarth(vec3 ro, vec3 rd, out float r2){
  float b = dot(ro, rd); vec3 c = ro - b*rd; r2 = dot(c, c);
  return c - rd*sqrt(max(0., 1. - r2));
}
vec2 lonlat(vec3 P){ return vec2(atan(P.y, P.x), asin(clamp(P.z, -1., 1.))) * DEG; }
`;

export const PACK = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uV, uT; uniform vec2 uPx;
void main(){ vec2 u = gl_FragCoord.xy * uPx; o = vec4(textureLod(uT, u, 0.).r, textureLod(uV, u, 0.).r, 0., 1.); }`;

/* A plate is stored in storm-centred polar-stretched space: distance r (degrees)
 * lands at (r / 8) ^ 0.6 of the half-width, so the core keeps the most pixels. */
export const CLOUD = `#version 300 es
precision highp float; precision highp sampler3D; precision highp sampler2DArray;
layout(location=0) out vec4 o;      // cloud-top height 0..1 (about 17 km), sqrt of cloud albedo, storm share, texture
${VIEW}
uniform sampler2D uNoise, uCoast, uSky, uDetail;   // uDetail: 4.57 degrees of 1 km cumulus, mean removed
uniform sampler2DArray uPlates;     // R height, G sqrt albedo
uniform sampler3D uEnv, uAir;       // steering u, v, vorticity ; shear u, v, humidity (x lon, y lat, z day)
uniform vec4 uEnvT;                 // z coord, has-env, unused, unused
uniform float uTime, uClouds;
uniform int uCount;
uniform vec3 uC[${MAX_STORMS}], uE[${MAX_STORMS}], uN[${MAX_STORMS}];
uniform vec4 uA[${MAX_STORMS}];     // V01, eye clarity, eye radius (deg), life
uniform vec4 uK[${MAX_STORMS}];     // rotation clock, reach (deg), size, seed
uniform vec4 uD[${MAX_STORMS}];     // decay, extra warmth, unused, unused
uniform vec4 uR[${MAX_STORMS}];     // second eyewall: strength, radius (deg), how much of the first is left
uniform vec4 uPi[${MAX_STORMS}], uPw[${MAX_STORMS}], uPa[${MAX_STORMS}], uPs[${MAX_STORMS}], uPe[${MAX_STORMS}];  // four plates: layer, weight, turn, scale, eye radius

float px;                           // degrees per pixel at this fragment
vec4 nz(vec2 p, float f){ return textureLod(uNoise, p*f, clamp(log2(f*px*512.) + .35, 0., 9.)); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
vec2 h2(float n){ return fract(sin(vec2(n*12.9898, n*78.233)) * 43758.5453); }

#ifdef TILT
/* Cubic B-spline in 4 taps, for heights: seen from the side, straight-line interpolation shows as flat tiles. */
void spline(vec2 at, vec2 n, out vec4 t, out vec4 w){
  vec2 p = at*n - .5, i = floor(p), f = p - i, w0 = (1.-f)*(1.-f)*(1.-f)/6., w3 = f*f*f/6., w1 = (4. - 6.*f*f + 3.*f*f*f)/6., g0 = w0 + w1, g1 = 1. - g0;
  t = vec4((i - .5 + w1/g0)/n, (i + 1.5 + w3/g1)/n); w = vec4(g0.x*g0.y, g1.x*g0.y, g0.x*g1.y, g1.x*g1.y);
}
#endif
vec2 plate(vec2 q, float layer, float pxp){
  float r = max(length(q), 1e-3), k = pow(r/8., .6)/r;                         // half-widths per degree
  vec3 at = vec3(.5 + .5*k*vec2(q.x, -q.y), layer); float raw = log2(pxp*k*256.) - .15, lod = clamp(raw, 0., 7.);
  vec2 v = textureLod(uPlates, at, lod).rg;
#ifdef TILT
  float l2 = max(lod + .8, 2.);                                                // heights are walked over, so take them smooth
  if (raw > -.1) v.r = textureLod(uPlates, at, l2).r;                          // the smooth filter is for true close-ups
  else { vec4 t, w; spline(at.xy, vec2(textureSize(uPlates, 0).xy)*exp2(-l2), t, w);
    v.r = dot(w, vec4(textureLod(uPlates, vec3(t.xy, layer), l2).r, textureLod(uPlates, vec3(t.zy, layer), l2).r, textureLod(uPlates, vec3(t.xw, layer), l2).r, textureLod(uPlates, vec3(t.zw, layer), l2).r)); }
#endif
  return v;
}

float fine(vec2 q, float pxq){ return textureLod(uDetail, q/4.57, clamp(log2(pxq*112.) - .3, 0., 9.)).r - .5; }

/* Fine streaks in the high cloud, combed outward along the storm's spiral. */
float comb(vec2 q, float pxq, float seed, float bend){
  float r = max(length(q), .06), s = (atan(q.y, q.x) + 1.15*log(r))/6.2832 + seed*7., l = log(r);
  s += bend*.10; vec2 a = vec2(s*3., l*.42 + seed*3.), b = vec2(s*9. + .3, l*1.1);
  float k = pxq*512./(6.2832*r)*1.5;
  float broad = textureLod(uNoise, a, clamp(log2(3.*k), 0., 9.)).g - .5; b.x += broad*.8;      // the broad strands push the fine ones about, so they never run evenly like grooves
  return broad*1.1 + (textureLod(uNoise, b, clamp(log2(9.*k), 0., 9.)).r - .5)*.60;
}
/* ---- one tropical cyclone, in storm-centred degrees ---------------------- */
vec4 cyclone(vec2 p0, int i, out float det){
  vec4 A = uA[i], K = uK[i], D = uD[i], Q = uR[i];
  float size = K.z, re = A.z, pxs = px/size;
  vec2 p = p0/size; float r = length(p); det = 0.; if (r > K.y*1.12 + 3.4) return vec4(0.);
  // Turn fast at the core and slower outside, then drift out with the cirrus. Two
  // copies half a cycle apart fade in and out so nothing ever winds up.
  float w = (1./(1. + pow(r/.85, 1.5)) + .035)*mix(.30, 1., smoothstep(.20, .46, A.x)), x = max(0., r/re - 1.), near = exp(-x*x*.25);
  const float T = 1.7;
  float near2 = 1. - smoothstep(.013, .030, pxs);                              // streaks are for close-ups only: on the map they would show as even grooves
  vec4 n1 = nz(p + h2(K.w*31.)*7., .13); float bend = textureLod(uNoise, p*.06 + K.w, 5.).b - .5; vec2 f = vec2(0.); float ww = 0., held = 0., all = 0., silk = 0., puff = 0.; vec4 n2 = vec4(0.); det = 0.;
  for (int k = 0; k < 2; k++){
    float ph = fract(K.x/T + float(k)*.5), wt = smoothstep(.2, .8, 1. - abs(2.*ph - 1.)); if (wt < .004) continue;
    vec2 q = rot(-w*(ph - .5)*T) * p * (1. - .05*(ph - .5)*smoothstep(1., 4., r));
    vec4 z2 = nz(q + h2(K.w*17.)*5., .52); n2 += wt*z2;                                      // turns with the clouds, and like them never winds up into tight arms
    det += wt*fine(q*size + K.w*3., px); if (r < 4.5 && near2 > .01) silk += near2*wt*comb(q, pxs, K.w, bend);
#ifdef TILT
    if (near2 > .01) puff += near2*wt*(nz(q*size + K.w*5., .85).g*.62 + nz(q*size + .37, 2.1).g*.38 - .5);   // seen from the side, tall cloud is a field of domes
#endif
    for (int j = 0; j < 4; j++){
      float pw = uPw[i][j]; if (pw < .004) continue;
      float s = uPs[i][j], e = uPe[i][j], eye = e > 0. ? 1. + (clamp(e/(re*s), .5, 2.) - 1.)*near : 1.;
      vec2 at = rot(-uPa[i][j]) * q * s * eye; float far = length(at); far = max(abs(at.x), abs(at.y))*pow(max(far, 1e-3)/8., .6)/max(far, 1e-3);
      float within = (1. - smoothstep(.88, .985, far))*(1. - smoothstep(.74, 1.02, far + (n1.r - .5)*.46 + (bend)*.30)); all += pw*wt; held += pw*wt*within; if (within < .004) continue;   // the picture ends here, along a ragged line
      vec2 v = plate(at, uPi[i][j], pxs*s*eye);
      float c = within*wt*(.30 + v.r); pw = pow(pw, 1.4)*c*c*c; f += v*pw; ww += pw;                    // cloud by cloud the colder top wins; a plain average looks like fog
    }
  }
  f /= max(ww, 1e-9);
  det = mix(det, silk*(.30 + .85*smoothstep(.36, .66, n1.r))*smoothstep(.20, .62, A.x)*(1. - .85*D.x)*(1. - smoothstep(3.2, 4.5, r)), smoothstep(.42, .66, f.r)*.9);
#ifdef TILT
  f.r += puff*mix(.030, .125, smoothstep(.40, .62, n1.r*.55 + n2.g*.45))*smoothstep(.26, .50, f.r)*mix(.25, 1., smoothstep(.8, 2.6, r))*(1. - .6*D.x);   // boiling in places, smooth ice cloud in others
#endif
  // Clear or fill the eye to match the strength of the storm.
  float hole = 1. - smoothstep(re*.35, re*1.05, r + (n2.r - .5)*re*.9);
  f.r = mix(f.r, min(f.r, .14 + .14*n2.g), hole*A.y*.55); f.g = mix(f.g, min(f.g, .34 + .40*n2.g), hole*A.y*.5);
  // Eyewall replacement: a second ring closes in, with a clearer moat inside it.
  if (Q.x > .002){
    float an = atan(p.y, p.x), rq = r*(1. + .07*sin(an*2. - K.x*.5 + K.w*9.)) + (n1.r - .5)*.30 + (n2.r - .5)*.16, w1 = re*1.75;
    float patchy = mix(1., smoothstep(-.9, .5, sin(an + K.x*.35 + K.w*20.) + (n1.g - .5)*2.4), .6);   // rarely a full circle
    float rt = (rq - Q.y)/.20, ring = exp(-rt*rt), gap = smoothstep(w1*1.05, w1*1.05 + .26, rq) * (1. - smoothstep(Q.y - .42, Q.y - .10, rq));
    f.r += Q.x*(ring*.07*f.r - gap*patchy*(.17 + .08*(1. - n1.g) + .05*(1. - n2.r))); f.g *= 1. - Q.x*gap*patchy*(.13 + .12*(1. - n1.g) + .08*(1. - n2.r));
  }
  // Land and cold water: tops warm, then the shield breaks into tatters.
  float tat = smoothstep(.30, .72, n1.r*.6 + n2.r*.4);
  f.r *= 1. - D.x*(.22 + .42*tat); f.g *= 1. - D.x*tat*.55;
  f.g *= 1. + (n2.r*.6 + n1.g*.4 - .5)*1.5*smoothstep(.28, .48, f.r)*(1. - smoothstep(.50, .74, f.g));   // thin ice cloud is fibrous, not a flat veil
  float weak = 1. - smoothstep(.11, .22, A.x); f.r *= 1. - weak*.30; f.g *= 1. - weak*(.10 + .34*tat);   // the last swirl of low cloud is thin and full of holes
  float rag = r + (n1.r - .5)*3.2 + (n1.g - .5)*1.2;
  float W = (1. - smoothstep(K.y*.62, K.y*1.12, rag - 2.6*f.r)) * A.w * smoothstep(0., .9, held/max(all, 1e-6));
  return vec4(clamp(f, 0., 1.), W, r);
}

/* ---- everything else in the sky ------------------------------------------
 * One wide picture holds several storm-free days over the Pacific, true to
 * latitude. For each place we try four longitudes of it, keep the ones whose
 * cloudiness suits the humidity there that day, and let the wind carry them. */
vec3 pano(vec2 at, vec2 wind, float want, float cl, float env){
  float w[4], sum = 0., la = 62. - 68.*at.y, warm = env*(1. - smoothstep(26., 34., la))*smoothstep(10., 17., la); vec2 stray = (textureLod(uNoise, at*vec2(5.3, 2.) + .3, 4.).rg - .5)*vec2(.040, .11);   // the joins wander, never along a straight line
  for (int k = 0; k < 4; k++){                                                 // k = 0 is the sky as it was; the rest step in where it does not fit
    vec2 m = textureLod(uSky, at + stray + vec2(float(k)*.2617 + .09, 0.), 6.6).rg;
    float d = env*(m.r*.85 + m.g*.12 - want)/.16, deck = warm*smoothstep(.16, .40, m.g)*(1. - smoothstep(.05, .22, m.r));   // the honeycomb decks of cold water do not belong over warm seas
    w[k] = exp(-float(k)*mix(9., .45, env) - deck*2.4)/(1. + d*d*(1. + .5*d*d)); sum += w[k];   // long tails: where nothing fits well the choice must still change slowly, or cloud decks end in a clean cut
  }
  float raw = log2(px/cl*4096./180.) - .1, lod = clamp(raw, 0., 8.), ww = 0.; vec3 f = vec3(0.);
  vec2 fray = textureLod(uNoise, at*vec2(17., 6.4) + .7, max(0., log2(px*48.))).rg - .5;
  for (int j = 0; j < 2; j++){
    float ph = fract(uTime/18. + float(j)*.5), wt = smoothstep(.28, .72, 1. - abs(2.*ph - 1.)); if (wt < .004) continue;
    vec2 c = at - wind*(ph - .5)*.09*vec2(1./(180.*cl), -1./68.);
    f.b += wt*fine(c*vec2(180.*cl, 68.), px);
    for (int k = 0; k < 4; k++){
      float pw = w[k]/sum - .12 + env*(k == 0 ? fray.x : k == 1 ? -fray.x : k == 2 ? fray.y : -fray.y)*.34*(1. - w[k]/sum); if (pw < 0.) continue;
      vec2 v = textureLod(uSky, c + vec2(float(k)*.2617 + .09, 0.), lod).rg;
#ifdef TILT
      vec2 u = c + vec2(float(k)*.2617 + .09, 0.); float l2 = max(lod + .8, 1.6);
      if (raw > -.3) v.r = textureLod(uSky, u, l2).r;
      else { vec4 t, q; spline(u, vec2(textureSize(uSky, 0))*exp2(-l2), t, q);
        v.r = dot(q, vec4(textureLod(uSky, t.xy, l2).r, textureLod(uSky, t.zy, l2).r, textureLod(uSky, t.xw, l2).r, textureLod(uSky, t.zw, l2).r)); }
#endif
      pw *= wt*(.32 + v.g); pw *= pw; f.rg += v*pw; ww += pw;
    }
  }
  f.rg /= max(ww, 1e-7); return f;
}
vec2 sky(vec2 ll, out float det){
  float cl = max(.25, cos(ll.y/DEG)), la = ll.y > 61. ? 122. - ll.y : ll.y, lb = ll.y < -61. ? 122. + ll.y : -ll.y;
  float inBand = uEnvT.y * smoothstep(-12., 2., ll.y) * (1. - smoothstep(58., 64., ll.y));
  vec3 et = vec3((ll.x + 180.)/360. + .5/180., clamp((61. - ll.y)/62., .02, .98), uEnvT.x);
  vec4 E = texture(uEnv, et);
  vec2 wind = mix(vec2(-4., 0.), E.rg*102. - 51.2, inBand);
  vec4 M = texture(uAir, et); float vort = mix(.5, E.a, inBand), rh = mix(.60, M.a*1.02, inBand), rhHere = mix(.60, M.b*1.02, inBand);
  float mid = smoothstep(24., 40., abs(ll.y)), wet = smoothstep(.36, .84, rh);
  float want = mix(.05, .46, wet) + mid*(vort - .5)*1.3 + mid*.06;
  // South of the equator the same sky is flipped, so its storms turn the right way there too.
  float north = smoothstep(-1.3, 1.3, ll.y + (textureLod(uNoise, ll*.045, 1.).r - .5)*7. + (textureLod(uNoise, ll*.16, 1.).g - .5)*2.); vec3 g = vec3(0.);
  if (north > 0.) g += north*pano(vec2(ll.x/180. + uEnvT.z, (62. - la)/68.), wind, want, cl, inBand);
  if (north < 1.) g += (1. - north)*pano(vec2(ll.x/180. + .41 + uEnvT.z*2., (62. - lb)/68.), wind*vec2(1., -1.), want, cl, 0.);
  vec2 f = g.rg; det = g.b;
  wet = smoothstep(.30, .80, rhHere); f.r *= mix(.72, 1.06, wet); f.g *= mix(.76, 1.03, wet);   // and thin it where that day was locally dry
  // Over land the sky was borrowed from the sea, so thin it, and clear the deserts.
  vec2 lp = vec2((ll.x+180.)/360., (90.-ll.y)/180.); float land = smoothstep(.46, .86, textureLod(uCoast, lp, 5.).r*.5 + textureLod(uCoast, lp, 6.).r*.5);
  float arid = land * smoothstep(12., 20., ll.y) * (1.-smoothstep(32., 38., ll.y)) * smoothstep(-20., -8., ll.x) * (1.-smoothstep(58., 72., ll.x));
  f.g *= 1. - land*(.35*(1. - smoothstep(.1, .35, f.r)) + arid*.6);
  if (ll.y < 1.) f *= mix(1., .82, smoothstep(1., -4., ll.y));
  // The picture stops at 62 degrees; plain noise covers the caps, which only the home globe shows.
  float cap = smoothstep(68., 80., abs(ll.y));
  if (cap > 0.){ float a = ll.x/DEG; vec2 q = (90. - abs(ll.y))*vec2(cos(a), sin(a)); q += (nz(q, .011).rg - .5)*6.; vec4 k = nz(q, .024), m = nz(q*mat2(.8,.6,-.6,.8), .09);
    f = mix(f, vec2(.34, .82)*smoothstep(.42, .72, k.r*.6 + m.r*.4 + (k.b - .4)*.22), cap); }
  return f;
}

void main(){
  float r2; vec3 ro, rd; ray(gl_FragCoord.xy, ro, rd); vec3 g = toEarth(ro, rd, r2), P = uRot*g;
  if (r2 > 1.0) { o = vec4(0.); return; }
  float mu = sqrt(max(1e-3, 1. - r2));
  px = DEG / uView.z;
#ifdef TILT
  px *= lean(g).z*mix(1., 1./max(.15, mu), .5);
#endif
  vec3 st = vec3(0.); float sw = 0., open = 1.;
  for (int i = 0; i < uCount; i++){
    float d = dot(P, uC[i]); if (d < .94) continue;            // ~20 deg reach
    vec2 q = vec2(dot(P, uE[i]), dot(P, uN[i])) * DEG;
    float l = length(q), det; q *= asin(min(1., l/DEG))*DEG/max(l, 1e-4);
    vec4 c = cyclone(q, i, det); if (c.b < .002) continue;
    float k = c.b/(.15 + c.a*c.a); st += vec3(c.rg, det)*k; sw += k; open *= 1. - c.b;   // between two storms the nearer one rules
  }
  vec2 ll = lonlat(P); vec3 f = vec3(0.);
  if (open > .003 && uClouds > .001) { float keep = px, det; px /= mix(1., mu, .5); f.rg = sky(ll, det); f.b = det; px = keep; }
  if (sw > 0.) f = mix(st/sw, f, open);
  // The pictures resolve 2 to 5 km. Closer than that, finer real cumulus fills in.
  float zoom = smoothstep(.055, .012, px), low = 1. - smoothstep(.10, .34, f.r);
  f.g += zoom * f.b * low * 1.6 * f.g * (1. - .6*f.g);
  float tex = f.b + .5;
  f.rg *= mix(1., uClouds, open);
  o = vec4(clamp(f.rg, 0., 1.), 1. - open, tex);
}`;

/* Side view only. How much sun each cloud column gets, worked out once per column so the
 * eye can then look through them in depth: height, sqrt albedo, light on the top, shadow
 * on whatever lies at sea level. */
const COLUMN = `
float opaque(float g){ float a = max(0., g - .085)/.915; return a*a; }
/* Thin cloud lets warmth through from below, so infrared puts it lower than it is. */
float topOf(vec4 c){ return min(1., c.r*mix(1.45, 1., smoothstep(.10, .60, opaque(c.g)))); }
`;
export const LIGHT = `#version 300 es
#define TILT
precision highp float; out vec4 o;
${VIEW}${COLUMN}
uniform sampler2D uCloud; uniform vec2 uCloudRes; uniform vec3 uSun;
vec4 cl(vec3 g){ return texture(uCloud, clamp(toScreen(g), vec2(.5), uCloudRes - .5)/vec2(textureSize(uCloud, 0))); }
void main(){
  float r2; vec3 ro, rd; ray(gl_FragCoord.xy, ro, rd); vec3 g = toEarth(ro, rd, r2); if (r2 > 1.){ o = vec4(0., 0., 1., 0.); return; }
  vec4 c = texelFetch(uCloud, ivec2(gl_FragCoord.xy), 0); float top = uTilt.w, mu = sqrt(max(1e-3, 1. - r2)), h0 = topOf(c), body = opaque(c.g);
  vec3 ax = normalize(cross(vec3(0., 1., .3), g)), ay = cross(g, ax); float px = lean(g).z/uView.z/max(.35, mu);
  float lit = 1., well = 0.;
  if (c.g > .07){
    vec2 slope = vec2(0.); float gAvg = 0., rim = 0., calm = mix(.42, 1., smoothstep(.12, .42, dot(g, uSun)));   // a grazing sun would etch every dome
    for (int k = 0; k < 3; k++){                                                // billows, towers and bands: about 3, 9 and 27 km
      float d = max(k == 0 ? .00045 : k == 1 ? .0014 : .0042, px*(1. + float(k)*1.6));
      vec4 e = cl(g + ax*d), w = cl(g - ax*d), n = cl(g + ay*d), z = cl(g - ay*d);
      slope += vec2(topOf(w) - topOf(e), topOf(z) - topOf(n))*top/(2.*d)*(k == 0 ? .55*calm : k == 1 ? .50*mix(calm, 1., .4) : .45);
      if (k == 1) gAvg = (e.g + w.g + n.g + z.g)*.25; if (k == 2) rim = (topOf(e) + topOf(w) + topOf(n) + topOf(z))*.25;
    }
    slope /= 1. + .55*length(slope);
    vec3 n = normalize(g + ax*slope.x + ay*slope.y); float flat_ = max(.12, dot(g, uSun)), lam = (dot(n, uSun) + .25)/(flat_ + .25);   // light soaks into cloud, so it wraps round
    lit = clamp(mix(1., lam, 1.05), .22, 1.35) * (1. + clamp((c.g - gAvg)*2.2, -.30, .20) + (c.a - .5)*.48*body);   // the satellite saw this texture: keep it
    well = smoothstep(.02, .30, rim - h0);
  }
  float up = dot(g, uSun), climb = max(.10, up/sqrt(max(.05, 1. - up*up))), go = .0011, sh = 0., sea = 0.; vec3 to = normalize(uSun - g*up);
  for (int i = 0; i < 8; i++){                                                  // walk toward the sun
    vec4 q = cl(normalize(g + to*go)); float h = topOf(q)*top - go*climb - .5*go*go, soft = .0006 + go*.16, thick = smoothstep(.12, .62, opaque(q.g));
    sh = max(sh, smoothstep(0., 1., (h - h0*top)/soft)*thick); sea = max(sea, smoothstep(0., 1., h/soft)*thick); go *= 1.62;
  }
  o = vec4(c.r, c.g, lit*(1. - .52*sh)*(1. - .55*well), sea);
}`;

/* ---- final view ------------------------------------------------------------ */
export const SHADE = `#version 300 es
precision highp float; precision highp sampler3D;
out vec4 o;
${VIEW}${COLUMN}
uniform sampler2D uCloud, uDay, uGround, uNight, uCoast, uNoise, uMpi;
uniform sampler3D uEnv, uAir;
uniform vec4 uEnvT;
uniform vec2 uCloudRes, uCloudOrg; uniform float uCloudScale;
uniform sampler2D uTileC, uTileS; uniform vec4 uTile; uniform vec2 uTileK;   // a sharper piece of land: its corner and scale in the world picture; how far it has faded in, and how many times finer (log2)
uniform float uIR, uLayer, uLayerMix, uDim, uGrid, uRound, uFade, uNightAmt, uTime;
uniform vec2 uSize; uniform vec3 uSun;            // sun direction in view space
#ifdef TILT
uniform vec4 uBolt;                                // lightning: where on the Earth, how bright
#endif
vec4 cl(vec2 f){ return texture(uCloud, clamp((f - uOrg)*uCloudScale + uCloudOrg, vec2(.5), uCloudRes - .5) / vec2(textureSize(uCloud, 0))); }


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
  k = mix(k, vec3(.93), smoothstep(-76., -87., c));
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
  vec2 f = gl_FragCoord.xy; float r2; vec3 ro, rd; ray(f, ro, rd);
  vec3 g0 = toEarth(ro, rd, r2), P = uRot*g0;                                  // g0: where the line of sight meets the sea
  float R = uView.z, dpr = uView.w, r = sqrt(r2);
  vec2 v = g0.xy;
  float mask = 1.;
  if (uRound > 0.){ vec2 q = abs(f - uOrg - uSize*.5) - uSize*.5 + uRound; mask = 1. - smoothstep(-.7, .7, length(max(q, 0.)) - uRound); }

  // --- space and the thin blue line
#ifdef TILT
  float edge = (r - 1.)/max(1e-6, fwidth(r));
#else
  float edge = (r - 1.)*R;
#endif
  float limbLit = .35 + .65*smoothstep(-.6, .7, dot(normalize(v + 1e-5), uSun.xy));
  vec3 space = vec3(.010,.017,.030);
  float hal = exp(-max(0., r - 1.)*46.);
  space += (vec3(.22,.50,.92)*pow(hal, 3.2)*.80 + vec3(.05,.14,.33)*hal*.24)*limbLit;
  float low = 0.;
#ifdef TILT
  // Where the sun sits low over the horizon its light crosses so much air that the lowest layers glow orange.
  vec3 lp = normalize(ro - dot(ro, rd)*rd); float rise = dot(lp, uSun);
  low = uNightAmt*smoothstep(-.20, -.02, rise)*(1. - smoothstep(.06, .34, rise)); float thin = max(0., r - 1.);
  space *= mix(1., smoothstep(-.24, .10, rise), uNightAmt);
  float ahead = max(0., dot(rd, uSun)), glow = mix(.55, 1.45, ahead*ahead*ahead*ahead);           // brightest toward the sun
  space += (vec3(1.35,.50,.13)*exp(-thin*430.)*1.15 + vec3(.50,.52,.50)*exp(-pow((thin - .0036)*430., 2.))*.42 + vec3(.13,.34,.78)*exp(-pow((thin - .0070)*210., 2.))*.62)*low*glow;   // amber, pale, then blue as the air thins
#endif
  vec2 sc = f/(dpr*11.), sg = floor(sc); vec3 st = fract(sin(dot(sg, vec2(12.98, 78.23)))*vec3(43758.5, 9171.3, 2617.7));
  float starR = length(fract(sc) - .2 - .6*st.yz)*11.;
  space += vec3(.62,.70,.84)*step(.982, st.x)*(.25 + .75*st.y*st.z)*exp(-starR*starR*1.6)*smoothstep(1.02, 1.1, r);
  if (edge > 1.){ o = vec4(space*uFade, 1.)*mask; return; }

  vec2 ll = lonlat(P);
  vec2 eq = vec2((ll.x + 180.)/360., (90. - ll.y)/180.);
  float mu = sqrt(max(0., 1. - r2));
#ifdef TILT
  float away = lean(g0).z, lod = max(0., log2(6144.*away/(TAU*R*sqrt(max(.1, mu)))));
#else
  float away = 1., lod = max(0., log2(6144./(TAU*R)));
#endif
  float coast = textureLod(uCoast, eq, max(0., lod-.5)).r - .5;             // + land
  float cpx = coast*2.*16.*(TAU*R/6144.);                                     // px from shore
  vec2 tq = (eq - uTile.xy)*uTile.zw, te = min(tq, 1. - tq); float near_ = uTileK.x*smoothstep(0., .06, min(te.x, te.y)), tl = lod + uTileK.y;
  if (near_ > 0.) cpx = mix(cpx, (textureLod(uTileS, tq, max(0., tl - .5)).r - .502)*32.*(TAU*R/6144.)*exp2(-uTileK.y), near_);
  float land = smoothstep(-.7, .7, cpx/dpr*1.4);

  // --- surface
  vec3 day = textureLod(uDay, eq, max(0., lod - .6)).rgb; day *= day;          // cheap linearise
  float fine = exp2((textureLod(uGround, eq, lod).r - .502)*4.);
  vec3 sea = vec3(.004,.023,.064) + vec3(.10,.95,1.)*max(0., day.b - day.r*1.3);   // turquoise over shallow banks
  float shelf = smoothstep(-7., 0., coast*32.) * (1.-land);
  sea += vec3(.002,.008,.008)*shelf*shelf;
  sea *= .90 + .20*textureLod(uNoise, eq*vec2(6., 3.), max(0., log2(6.*512./(TAU*R)))).r;   // plankton and swell: no two patches of sea are quite the same blue
  day *= fine; if (near_ > 0. && land > 0.){ vec3 dt = textureLod(uTileC, tq, max(0., tl - .5)).rgb, dm = textureLod(uTileC, tq, tl + 4.).rgb + .01; dt /= dm; day = mix(day, dm*dm*pow(dt, vec3(2.7)), near_); }   // local contrast up a little: air and tone mapping eat it
  float past = clamp(log2(TAU*R/6144./sqrt(max(.1, away*away))) - .3 - uTileK.y*near_, 0., 2.6);        // zoomed in beyond the map's own pixels: carry on with invented detail
  if (past > 0. && land > 0.){
    vec2 gp = eq*vec2(360.*max(.2, cos(ll.y/DEG)), 180.); float px = log2(512.*360./(TAU*R)*max(1., away));
    vec2 ga = vec2(-gp.y, gp.x), gb = mat2(.88, .47, -.47, .88)*gp;             // each turned its own way, so no grain shows
    float bump = (textureLod(uNoise, gb*.31, max(0., px - 1.7)).r - .5)*.45 + (textureLod(uNoise, ga*.61 + .37, max(0., px - .7)).r - .5)*.5 + (textureLod(uNoise, gp*.97 + .71, max(0., px)).r - .5)*.5 + (textureLod(uNoise, ga*2.3 + .13, max(0., px + 1.2)).r - .5)*.45;
    day *= exp2(bump*past*.85);
  }
  vec3 ground = day*1.62/(1. + .85*day) + vec3(.005,.009,.015);
  vec3 col = mix(sea, ground, land);
  // Sunlight on the water: a broad sheen with a brighter heart, as wide as the waves are rough.
  float half_ = max(0., dot(normalize(uSun - rd), g0));
  float graze = 1. - max(0., dot(normalize(uSun - rd), uSun)), fres = min(1. + 48.*graze*graze*graze*graze*graze, 14.);   // water mirrors a low sun far better
  #ifdef TILT
  float glint = pow(half_, 60.)*.055 + pow(half_, 190.)*.120*(.82 + .36*textureLod(uNoise, eq*vec2(26., 13.), max(0., log2(26.*512./(TAU*R)*max(1., away)))).g);
#else
  float glint = pow(half_, 14.)*.016;                                          // from above, only a faint brightening: a round spot reads as a smudge
#endif
  col += glint*fres*mix(vec3(.86,1.,1.10), vec3(.86,.49,.22), uNightAmt*(1. - smoothstep(.05, .45, uSun.z)))*(1.-land);   // silver by day, gold at dusk

  // --- clouds
#ifdef TILT
  // Look down through the cloud, front to back. Each stretch of the line of sight adds what the
  // column there holds between two heights: a thick one is solid, a thin one a veil at its own level.
  float top = uTilt.w, b = dot(ro, rd), ta = -b - sqrt(max(0., b*b - dot(ro, ro) + (1. + top)*(1. + top))), tb = dot(g0 - ro, rd);
  float grain = fract(52.9829189*fract(dot(f, vec2(.06711056, .00583715)))), least = (tb - ta)/52., t = ta, a0 = top, T = 1., W = 0., lit = 0., tall = 0.; vec3 gc = vec3(0.);
  for (int i = 0; i < 68; i++){
    float t1 = min(t + least, tb); vec3 q = ro + rd*mix(t, t1, grain); float l = length(q); vec4 c = cl(toScreen(q/l));
    float H = topOf(c)*top, clear_ = l - 1. - H*1.2 - .0004; if (clear_ > 0.) t1 = min(max(t1, t + clear_*.6), tb);   // stride over clear air
    float a1 = length(ro + rd*t1) - 1., A = opaque(c.g), solid = smoothstep(.30, .92, A), th = max(H*mix(.22, 1., solid), 1e-5), rim = H + th*.12;
    float held = clamp((rim - a1)/th, 0., 1.) - clamp((rim - a0)/th, 0., 1.);
    float w = T*(1. - exp(log(max(1e-3, 1. - .985*A))*held*mix(1./max(.30, mu), 9., solid)));
    lit += w*c.b*mix(.66, 1.02, smoothstep(0., .95, .5*(a0 + a1)/max(H, 1e-5))); tall += w*c.r; gc += w*q; W += w; T -= w;
    if (T < .015 || t1 >= tb) break; t = t1; a0 = a1;
  }
  vec4 here = cl(toScreen(g0)), c = vec4(tall, 0., 0., 0.); float A = min(1., W*1.02), sh = here.a; lit = W > 1e-3 ? lit/W*.86 : 1.; lit = mix(pow(max(lit, 0.), 1.35)*.93, lit, uNightAmt); gc = W > 1e-3 ? normalize(gc) : g0;
  c.g = sqrt(A);
#else
  float h1 = max(dpr*1.1, .9/uCloudScale), h2 = max(dpr*3.4, 2.2/uCloudScale);   // never finer than the cloud field itself
  #define AT(q) cl(f + (q))
  vec4 c = AT(vec2(0.));
  // relief: mostly the infrared cloud-top height, sharpened by the visible picture
  #define TOP(q) ((q).r + .06*(q).g)
  vec2 g1 = vec2(0.), g2 = vec2(0.); float seen = 0.;
  if (c.g > .07){
  g1 = vec2(TOP(AT(vec2(-h1,0.))) - TOP(AT(vec2(h1,0.))), TOP(AT(vec2(0.,-h1))) - TOP(AT(vec2(0.,h1))));
  vec4 a1 = AT(vec2(-h2,0.)), a2 = AT(vec2(h2,0.)), b1 = AT(vec2(0.,-h2)), b2 = AT(vec2(0.,h2));
  g2 = vec2(TOP(a1) - TOP(a2), TOP(b1) - TOP(b2)); seen = c.g - .25*(a1.g + a2.g + b1.g + b2.g);
  }
  float kmPx = 6371.*away/R, slope = clamp(20./kmPx/dpr, 1.4, 5.5);
  vec2 g = g1*.62 + g2*.40; g /= 1. + 3.*length(g);
  vec3 n = normalize(vec3(g*slope, 1.));
  float lam = dot(n, uSun)/max(.2, uSun.z);                                   // 1 on a flat top
  float sh = 0., t0 = TOP(c); vec2 sd = normalize(uSun.xy)*dpr;
  for (int i = 1; i <= 6; i++){ float d = float(i)*float(i)*.5 + 1.2; vec4 q = AT(sd*d); sh = max(sh, (TOP(q) - t0 - d*.017)*(1. - float(i)/8.)); }
  sh = smoothstep(.02, .30, sh);
  float A = opaque(c.g);
  float lit = clamp(mix(1., lam, .72), .35, 1.32) * (1. - .34*sh) * (1. + clamp(seen*2.4, -.22, .14) + (c.a - .5)*.50*A)*.89;
#endif
  #ifdef TILT
  const float LIT = 1.05;
#else
  const float LIT = .86;
#endif
  vec3 white = mix(vec3(.50,.58,.72), vec3(1.0,.985,.96), smoothstep(.42, LIT, lit)) * lit;
  col *= 1. - .50*sh*(1. - A);
  vec3 vis = mix(col, white*.97, clamp(A*1.03, 0., 1.));
#ifdef TILT
  vis *= (1. + .55*vis)/(1. + .62*vis*vis);                                   // a photographer's curve: bright tops, deep sea
#endif
  float body = smoothstep(.05, .7, A);
  // day side, haze and limb darkening
  float sunUp = smoothstep(-.12, .40, dot(g0, uSun));
  sunUp = mix(1., sunUp, uNightAmt);
  vec3 lights = textureLod(uNight, eq, max(0., lod - 1.)).rrr*vec3(1.,.72,.38);
  vec3 dusk = mix(vec3(1.12,.74,.50), mix(vec3(.62,.72,.98), vec3(1.42,.90,.55), smoothstep(.42, 1.12, lit)), clamp(A*1.4, 0., 1.));
  vis *= mix(dusk, vec3(1.), smoothstep(.02, .80, sunUp));                    // low sun reddens what it lights and leaves the shade blue
  vis = vis*mix(.018, 1., sunUp) + lights*lights*(1.-sunUp)*(1.-body)*2.4 + white*A*(1.-sunUp)*vec3(.010,.016,.030);
#ifdef TILT
  if (uBolt.w > 0.){                                                            // lit from inside, so the thickest cloud glows and the gaps stay dark
    vec3 at = uRot*gc; vec2 bq = (at.xy + at.z*vec2(.37, .61))*3.1; float d = length(at - uBolt.xyz)*DEG, lump = textureLod(uNoise, bq, 1.).g*.65 + textureLod(uNoise, bq*2.7, 0.).r*.35;
    d *= mix(2.1, .75, smoothstep(.34, .66, lump));                             // towers catch the light and the cloud between them hides it
    vis += vec3(.66,.78,1.)*uBolt.w*(exp(-d*d*11.)*.95 + exp(-d*2.2)*.42)*mix(.35, 1.25, smoothstep(.30, .70, lump))*smoothstep(.15, .55, c.r)*A*(.30 + .70*c.g)*uNightAmt;
  }
  float haze = mix(pow(1.-mu, 2.6)*.62, .92*(1. - exp(-.042/max(mu, .012))), smoothstep(0., .5, uTilt.y));   // the air you look through
  vis = mix(vis, mix(vec3(.16,.34,.62), vec3(.34,.52,.78), smoothstep(.2, .9, haze))*mix(.10, 1., sunUp), haze);
  vis += vec3(.95,.36,.12)*low*pow(smoothstep(.35, 1., haze), 2.)*.42;
#else
  float haze = pow(1.-mu, 2.6);
  vis = mix(vis, vec3(.16,.34,.62)*mix(.10, 1., sunUp), haze*.62);
#endif
  vis = sqrt(max(vis, 0.));                                                   // back to display space
  vis = mix(vec3(dot(vis, vec3(.3,.55,.15))), vis, 1.08);

  // --- infrared: the height channel is a real 10.3 micron temperature, rescaled
  float absLat = abs(ll.y);
  float sfc = mix(27. - .010*absLat*absLat, 25. - .012*absLat*absLat, land);
  float bt = mix(sfc, -86., c.r);
  vec3 ir = irColor(bt);
  ir = mix(ir, vec3(.62,.66,.70), (1.-smoothstep(.4, 1.3, abs(cpx)/dpr))*.45*(1.-smoothstep(.2, .6, c.r)*.6));
  ir *= mix(1., .55, pow(1.-mu, 3.));
  col = mix(vis, ir, uIR);

  // --- data layers
  if (uLayer > .5 && uLayerMix > .001){
    float band = smoothstep(-.2, 3.5, ll.y)*(1.-smoothstep(58.5, 60., ll.y));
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
    vec3 mixd = lc*(.84 + .40*lum);
    col = mix(col, mix(under, mixd, a), uLayerMix*band);
    col = mix(col, mix(vec3(.07,.09,.12), vec3(.16,.18,.20), dot(day, vec3(1.)))+lum*.22, uLayerMix*land*(uLayer > 1.5 && uLayer < 2.5 ? .88 : .55));
    // Past the equator (and 60 N) there is no weather on file: one dark, even tone, so it reads as unknown.
    vec3 quiet = dot(col, vec3(.3,.5,.2))*vec3(.30,.34,.38) + vec3(.030,.058,.086); col = mix(col, quiet, uLayerMix*(1.-band)*.94);
    float shore = 1.-smoothstep(.3, 1.5, abs(cpx)/dpr);
    col = mix(col, vec3(.94,.97,1.), shore*uLayerMix*mix(.3, .65, band));
  }
  if (uGrid > 0.){
    vec2 g = abs(fract(ll/10. - .5) - .5)*10.*R/DEG; g.x *= max(.1, cos(ll.y/DEG));
    col = mix(col, vec3(.75,.85,.95), (1.-smoothstep(.0, .9*dpr, min(g.x, g.y)))*uGrid*mu);
  }
  col *= uDim;
  float aa = smoothstep(1., -1., edge);
  col = mix(space, col, aa);
  col += (fract(sin(dot(f, vec2(12.9898,78.233)))*43758.5453) - .5)/255.;
#ifdef TILT
  o = vec4(col*uFade, uRound > 0. ? 1. : 1. - .95*smoothstep(.62, .34, mu)*smoothstep(3., 9., -edge))*mask;   // tells the lens how much hazy air lies in between
#else
  o = vec4(col*uFade, 1.)*mask;
#endif
}`;

/* Side view only, over the finished picture. Real cameras never draw a hard one-pixel edge:
 * smooth the outline of tall cloud along its own direction (after FXAA by Timothy Lottes), and
 * let the brightest cloud and the glowing horizon spill a little light, as a lens does. */
export const LENS = `#version 300 es
#define TILT
precision highp float; out vec4 o;
uniform sampler2D uPic; uniform vec4 uLens;            // offset in the canvas, how much glow, fade
float lum(vec3 c){ return dot(c, vec3(.30, .59, .11)); }
vec3 soft(vec2 p, float lod){                           // B-spline, so the small copies enlarge without squares
  vec2 n = vec2(textureSize(uPic, int(lod))), q = p*n - .5, i = floor(q), f = q - i;
  vec2 w0 = (1.-f)*(1.-f)*(1.-f)/6., w3 = f*f*f/6., w1 = (4. - 6.*f*f + 3.*f*f*f)/6., w2 = 1.-w0-w1-w3, g0 = w0+w1, g1 = w2+w3, a = (i - .5 + w1/g0)/n, b = (i + 1.5 + w3/g1)/n;
  return g0.y*(g0.x*textureLod(uPic, a, lod).rgb + g1.x*textureLod(uPic, vec2(b.x, a.y), lod).rgb) + g1.y*(g0.x*textureLod(uPic, vec2(a.x, b.y), lod).rgb + g1.x*textureLod(uPic, b, lod).rgb);
}
void main(){
  vec2 px = 1./vec2(textureSize(uPic, 0)), p = (gl_FragCoord.xy - uLens.xy)*px;
  #define AT(x, y) textureLod(uPic, p + vec2(x, y)*px, 0.).rgb
  vec3 m = AT(0., 0.); float M = lum(m), a = lum(AT(-1., 1.)), b = lum(AT(1., 1.)), c = lum(AT(-1., -1.)), d = lum(AT(1., -1.)), lo = min(M, min(min(a, b), min(c, d))), hi = max(M, max(max(a, b), max(c, d)));
  float hard = smoothstep(.07, .19, hi - lo);              // only true edges: fine texture is left alone, or crisped a touch
  vec3 plain = m + clamp((M - (a + b + c + d)*.25)*.22, -.03, .03);
  if (hard > 0.){
    vec2 dir = vec2(c + d - a - b, a + c - b - d); float cut = max((a + b + c + d)*.03, .008);
    dir = clamp(dir/(min(abs(dir.x), abs(dir.y)) + cut), -8., 8.);
    vec3 A = .5*(AT(dir.x*(-1./6.), dir.y*(-1./6.)) + AT(dir.x/6., dir.y/6.)), B = A*.5 + .25*(AT(dir.x*-.5, dir.y*-.5) + AT(dir.x*.5, dir.y*.5)); float q = lum(B);
    m = mix(plain, q < lo || q > hi ? A : B, hard);
  } else m = plain;
  // Toward the horizon the picture is smoothed a little, as haze does; it also hides the steps taken through far cloud.
  float far = 1. - textureLod(uPic, p, 0.).a; if (far > .01) m = mix(m, .125*(AT(-.7, -.6) + AT(.7, -.6) + AT(-.7, .6) + AT(.7, .6) + AT(-1.7, -.5) + AT(1.7, .5) + AT(-.6, 1.4) + AT(.6, -1.4)), far);
  vec3 g = max(soft(p, 4.) - .40, 0.)*.55 + max(soft(p, 6.) - .30, 0.)*.45;
  m = 1. - (1. - m)*(1. - g*uLens.z);
  o = vec4(m + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)))*43758.5453) - .5)/255., 1.);
}`;
