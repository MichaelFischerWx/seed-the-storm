# Seed the Storm

A forecasting game about tropical cyclones. Four young storms are placed on a real
ocean, on a real date. You read the wind shear and the ocean, pick the one that will
get the strongest, and call its peak category. Then you watch all four grow or fall
apart, and find out why.

Play it at <https://michaelfischerwx.github.io/seed-the-storm/>.

## How a round works

1. **Read the weather.** Satellite, infrared, wind shear and ocean potential layers,
   steering winds, and a slider that runs the shear forward up to seven days. Three
   recon flights per game show one storm's next five days.
2. **Make the call.** Pick a storm and its peak category. Double one round per game.
3. **Watch the race.** Up to 15 days, with a live close-up of each storm.
4. **Debrief.** Wind speed for all four on one chart, with the shear, ocean and land
   the selected storm was crossing drawn underneath. Drag it and the globe follows.
   Then a plain explanation built from the storm's own numbers, a comparison with the
   real storms of that month, and the chance to plant your own storm in the same weather.

Ways to play: a **daily** forecast (3 rounds, the same for everyone, new at 00 UTC), a
**season** in the Atlantic, East Pacific, West Pacific or North Indian (6 rounds), or a
**world tour**. The **Storm Lab** is one storm and three sliders, for learning what
matters before you play. **Field notes** are short lessons that unlock when you see the
thing happen.

| Scoring | Points |
|---|---|
| Strongest storm | 100 (up to 60 for coming close) |
| Peak category | 50 exact, 25 one off |
| Unused recon flight | 15 each |

Winds are compared to the nearest 5 kt, as in best-track data, so a photo finish counts
for both storms.

## Run it

It is a static site with no build step and no dependencies:

```sh
python3 -m http.server 8091
open http://localhost:8091
```

It needs WebGL 2 and `DecompressionStream`: Chrome or Edge 80+, Firefox 113+, Safari 16.4+.

## Code

| File | What it does |
|---|---|
| `js/main.js` | Boot, home, shared links, About |
| `js/game.js` | Brief, race, debrief, plant your own, summary |
| `js/lab.js`, `js/notes.js` | Storm Lab, field notes |
| `js/stage.js` | Camera, map gestures, tracks, wind particles, live storm windows |
| `js/gfx/shaders.js` | The clouds, lighting, infrared and data layers (GLSL) |
| `js/gfx/look.js` | Turns intensity, shear and decay into a storm's appearance |
| `js/gfx/globe.js` | WebGL plumbing: textures, passes, viewports, snapshots |
| `js/sim/era5.js` | Loads and samples the data pack |
| `js/sim/model.js` | Track and intensity model |
| `js/sim/deal.js` | Basins, seasons, and choosing four storms worth arguing about |
| `js/sim/story.js` | Explains a finished storm in words, from its numbers |
| `js/score.js`, `js/share.js`, `js/leaderboard.js` | Points, links and picture cards, optional global board |
| `styles.css` | Layout per screen, driven by `body[data-screen]` |

Everything the player sees behind the interface is one WebGL canvas. Screens never draw:
they set state on `Stage` and leave transparent holes (`#frame`, `.win`) that the globe
and the storm close-ups are aimed at. Resolution drops automatically when frames run long.

### How the storms are drawn

Nothing is a photo or a video. Each frame, a shader builds a field of cloud height and
opacity, then lights it as a visible image or maps it to brightness temperature for the
infrared view. The storm's structure follows its state, loosely after the Dvorak patterns:

- **Weak:** ragged convection and curved bands. **Hurricane:** a dense overcast and a
  forming eye. **Major:** a clear, round eye in cold, smooth cloud.
- **Shear** pushes the overcast downshear-left and exposes the center.
- **Land and cool water** warm the cloud tops and thin the storm. Poleward storms stretch out.

Two simplifications, both stated in the game: rotation is slowed down, and the shear
*direction* is a regional climatology, because the data pack stores only its magnitude.
Storms are enlarged on the map (not in the close-ups) so they can be read.

## Physics

- **Track.** Beta-and-advection: 0.75·V850 + 0.25·V200 steering plus about 2 m/s of beta
  drift. RK4, hourly.
- **Intensity.** LGEM (DeMaria 2009, *MWR* 137, 68–82): `dV/dt = κV − βV(V/Vmpi)^n` over
  water with β = 1/24 h⁻¹ and n = 2.5, and Kaplan–DeMaria decay over land. κ depends on
  shear alone, falling to zero near 29 kt. The pack has no instability field, so the
  published shear–convection terms are left out.
- **Deterministic.** The same date and place always grow the same storm, so the daily is
  fair and a shared link replays exactly.
- **Not modeled:** ocean cooling by the storm, dry air, eyewall cycles, trough
  interaction, storm-to-storm effects. This is a teaching game, not guidance.

The Storm Lab uses the same intensity equation with an empirical potential intensity from
sea temperature (DeMaria and Kaplan 1994).

## Data

`data/` (about 790 MB, committed) holds ERA5 for 0–60°N, all longitudes, at 1°, for June to
December 1991–2020: daily steering wind and 200–850 hPa shear (with the vortices of real
storms smoothed out, so they do not disturb the invented ones), monthly gridded potential
intensity, monthly SST climatology and a 0.1° land mask. A round downloads one month,
roughly 4 MB. `data/climo.json` holds the IBTrACS percentiles used in the debrief. The
builders are in [`migrate/`](migrate/): `build_nh_pack.py`, `build_mpi_pack.py`,
`build_landmask.py`, `build_climo_percentiles.py`.

The dealer only draws months listed in `data/manifest.json`, so a smaller pack works for
testing. Point elsewhere with `window.SEEDSTORM_DATA = { base: 'https://…' }`.

`assets/earth/` is built by `migrate/build_earth.py` from NASA Blue Marble, NASA Black
Marble and Natural Earth coastlines.

## Leaderboard (optional)

Without it, scores stay on the device. To turn on the global board, run
[`supabase_setup.sql`](supabase_setup.sql) and then [`supabase_v2.sql`](supabase_v2.sql) in
the Supabase SQL editor; the URL and publishable key are in `index.html`. Version 2 ranks
forecast points in its own table, `forecasts`. The original `scores` table of ACE totals is
left as it was. The board is always off on `localhost`.

## Credits

Contains modified Copernicus Climate Change Service information (ERA5). IBTrACS from NOAA
NCEI. Blue Marble and Black Marble from NASA. Coastlines from Natural Earth. Typeface:
Archivo, under the SIL Open Font License (`assets/fonts/OFL.txt`).
