/* env.js — packs a month of ERA5 into the textures the globe samples.
 *
 *   setEnv  RGBA8 3D texture (lon, lat, day): steering u, steering v, cyclonic
 *           vorticity of that steering, vertical shear. The GPU interpolates
 *           between days, so the sky and the shear map evolve together.
 *   setMpi  R8 potential intensity, bled a few cells over land so the coast is
 *           cut by the sharp shoreline texture rather than by 1° boxes.
 */
const clamp8 = (x) => (x < 0 ? 0 : x > 255 ? 255 : x);

export function packEnv(env, frames) {
  const { ny, nx } = env.shear.grid, st = ny * nx, last = env.nDays - 1;
  const out = new Uint8Array(st * frames * 4), z = new Float32Array(st), t = new Float32Array(st);
  for (let f = 0; f < frames; f++) {
    const o = Math.min(last, env.start + f) * st, U = env.steeru.values, V = env.steerv.values, S = env.shear.values;
    for (let i = 0; i < ny; i++) {
      const lat = 60 - i, c = Math.max(0.3, Math.cos((lat * Math.PI) / 180)), iu = Math.max(0, i - 1), id = Math.min(ny - 1, i + 1);
      for (let j = 0; j < nx; j++) {
        const jl = (j + nx - 1) % nx, jr = (j + 1) % nx;
        z[i * nx + j] = (V[o + i * nx + jr] - V[o + i * nx + jl]) / (2 * 111195 * c) - (U[o + iu * nx + j] - U[o + id * nx + j]) / ((id - iu) * 111195);
      }
    }
    for (let pass = 0; pass < 2; pass++) {                    // smooth to synoptic scale
      for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
        let s = 0, n = 0;
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const y = i + a; if (y >= 0 && y < ny) { const q = z[y * nx + ((j + b + nx) % nx)]; if (q === q) { s += q; n++; } } }
        t[i * nx + j] = n ? s / n : 0;
      }
      z.set(t);
    }
    for (let k = 0; k < st; k++) {
      const p = (f * st + k) * 4;
      out[p] = clamp8((U[o + k] / 80 + 0.5) * 255); out[p + 1] = clamp8((V[o + k] / 80 + 0.5) * 255);
      out[p + 2] = clamp8((0.5 + z[k] * 6500) * 255); out[p + 3] = clamp8((S[o + k] * 1.94384 / 60) * 255);
    }
  }
  return { nx, ny, days: frames, data: out };
}

export function packMpi(env) {
  const { ny, nx } = env.mpi.grid, a = Float32Array.from(env.mpi.values), good = (x) => x === x && x > 5;
  for (let pass = 0; pass < 6; pass++) {
    const b = a.slice();
    for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
      if (good(b[i * nx + j])) continue;
      let s = 0, n = 0;
      for (let y = Math.max(0, i - 1); y <= Math.min(ny - 1, i + 1); y++) for (let x = -1; x <= 1; x++) { const q = b[y * nx + ((j + x + nx) % nx)]; if (good(q)) { s += q; n++; } }
      if (n) a[i * nx + j] = s / n;
    }
  }
  const data = new Uint8Array(ny * nx);
  for (let k = 0; k < data.length; k++) data[k] = clamp8(((a[k] === a[k] ? a[k] : 0) / 200) * 255);
  return { nx, ny, data };
}

/* Which way the shear points (radians, math convention). The pack stores shear
 * MAGNITUDE only, so this is climatology for the visuals, not data: westerly
 * shear almost everywhere, turning with the flow in the mid-latitudes, and
 * easterly under the summer Asian monsoon's tropical easterly jet. */
export function shearDirection(env, day, lat, lon, steer) {
  const m = env.month, monsoon = m >= 6 && m <= 9;
  if (monsoon && lon > 40 && lon < 150 && lat < (lon > 105 ? 18 : 22)) return Math.PI * 1.06;
  const w = Math.max(0, Math.min(1, (lat - 20) / 14));
  if (steer && steer[0] > 0) return Math.atan2(steer[1], steer[0]) * w + 0.12 * (1 - w);
  return 0.12;
}
