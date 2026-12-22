/* look.js — turns forecast numbers into the way a storm should look from space.
 *
 * The mapping follows how satellite analysts read storms (the Dvorak idea):
 * a loose cluster -> curved bands -> a dense overcast -> a ragged eye -> a clear
 * eye in a cold ring. Shear pushes the cold cloud off the centre; land and cold
 * water break it apart.
 */
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

/* s: { v kt, shear kt, dir (radians, direction the shear points toward, math
 *      convention), m 0..1 core moisture, decay 0..1, lat, seed, size }      */
export function stormLook(s) {
  const v = s.v, V = clamp(v / 160, 0, 1.1), decay = s.decay || 0;
  const shear = s.shear || 0;
  const dry = clamp((0.48 - (s.m == null ? 0.6 : s.m)) / 0.28, 0, 1);              // a dried-out core loses its thunderstorms
  const felt = clamp((shear - 9) / 30, 0, 1) * (1 - 0.45 * smooth(70, 140, v)) * (0.85 + 0.3 * dry);   // strong vortices resist tilt
  const org = smooth(26, 82, v) * (1 - 0.35 * felt) * (1 - 0.5 * decay) * (1 - 0.25 * dry);
  const eyeClear = smooth(70, 112, v) * (1 - 0.8 * felt) * (1 - decay);
  const et = smooth(34, 46, Math.abs(s.lat || 0));
  const lean = felt * mix(1.7, 0.75, smooth(40, 120, v));
  return {
    A: [V, org, mix(0.44, 0.27, smooth(75, 150, v)), eyeClear],
    B: [Math.cos(s.dir || 0) * lean, Math.sin(s.dir || 0) * lean, felt, s.life == null ? 1 : s.life],
    D: [mix(1.25, 2.15, smooth(30, 115, v)) * (1 - 0.18 * felt) * (1 - 0.14 * dry), mix(0.75, 1.0, org) * (1 - 0.5 * decay) * (1 - 0.35 * dry), decay, et],
  };
}

/* Visual rotation rate (rad/s of real time). True eyewall winds at time-lapse
 * speed would alias into a blur, so this is slowed to stay readable, but it
 * still rises with intensity. */
export const spinRate = (v) => 0.22 + 0.85 * smooth(25, 140, v);
