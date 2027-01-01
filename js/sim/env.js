/* env.js — packs a month of ERA5 into the textures the globe samples.
 *
 *   setEnv  RGBA8 3D textures (lon, lat, day) on the pack's 2-degree grid. One holds
 *           the steering wind and its cyclonic vorticity, the other shear u, shear v
 *           and humidity. Apart from the vorticity these are the pack's own bytes.
 *           The fourth channels hold broad averages of the vorticity and the humidity.
 *           The GPU interpolates between days, so the sky and the data maps evolve
 *           together.
 *   setMpi  R8 potential intensity, bled a few cells over land so the coast is
 *           cut by the sharp shoreline texture rather than by 1° boxes.
 */
const VORT = 9000;                           // cyclonic vorticity (1/s) -> texture units
const clamp8 = (x) => (x < 0 ? 0 : x > 255 ? 255 : x);

export function packEnv(env, frames) {
  const { ny, nx } = env.steer.grid, n = ny * nx * 4, last = env.nDays - 1, data = new Uint8Array(n * frames), air = new Uint8Array(n * frames);
  for (let f = 0; f < frames; f++) {
    const o = Math.min(last, env.start + f) * n; data.set(env.steer.data.subarray(o, o + n), f * n); air.set(env.air.data.subarray(o, o + n), f * n);
    const at = (i, j, c) => data[f * n + (i * nx + ((j + nx) % nx)) * 4 + c] / 2.5;
    for (let i = 0; i < ny; i++) {
      const c = Math.max(0.3, Math.cos(((60 - 2 * i) * Math.PI) / 180)), iu = Math.max(0, i - 1), id = Math.min(ny - 1, i + 1);
      for (let j = 0; j < nx; j++) {
        const z = (at(i, j + 1, 1) - at(i, j - 1, 1)) / (4 * 111195 * c) - (at(iu, j, 0) - at(id, j, 0)) / ((id - iu) * 2 * 111195);
        data[f * n + (i * nx + j) * 4 + 2] = clamp8((0.5 + z * VORT) * 255);
      }
    }
  }
  broad(air, 2, air, 3, nx, ny, frames); broad(data, 2, data, 3, nx, ny, frames);
  return { nx, ny, days: frames, data, air: { nx, ny, data: air } };
}

/* Average one channel over about 14 degrees each way into another. The sky picks its
 * clouds by this broad view, so that whole weather systems survive the choice. */
function broad(from, c, to, d, nx, ny, frames, r = 3) {
  const row = new Float32Array(nx * ny);
  for (let f = 0; f < frames; f++) {
    const o = f * nx * ny * 4;
    for (let i = 0; i < ny; i++) for (let j = 0, t = 0; j < nx; j++) {
      if (!j) for (let k = -r; k <= r; k++) t += from[o + (i * nx + ((k + nx) % nx)) * 4 + c];
      else t += from[o + (i * nx + ((j + r) % nx)) * 4 + c] - from[o + (i * nx + ((j - r - 1 + nx) % nx)) * 4 + c];
      row[i * nx + j] = t / (2 * r + 1);
    }
    for (let j = 0; j < nx; j++) for (let i = 0; i < ny; i++) {
      let t = 0; for (let k = -r; k <= r; k++) t += row[Math.max(0, Math.min(ny - 1, i + k)) * nx + j];
      to[o + (i * nx + j) * 4 + d] = t / (2 * r + 1);
    }
  }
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
