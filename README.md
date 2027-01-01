# Seed the Storm

A forecasting game about tropical cyclones, played in real past weather. You read the wind
shear, the humidity and the ocean, and work out where a storm will grow the strongest.
In the **daily** you plant your own storm anywhere on the ocean. In a **season** you pick
the strongest of four. Either way you watch it play out, and find out why.

Play it at <https://michaelfischerwx.github.io/seed-the-storm/>.

## The daily

Three oceans (Atlantic, East Pacific, West Pacific), the same for everyone, new at 00 UTC.

1. **Plant a storm** anywhere on warm, open ocean. A line shows where the winds will carry
   it over the next week, and the look-ahead slider moves it along that line, with the
   shear, humidity and ocean limit it will meet. Tap again to move it.
2. **Race the rival**, which always starts at the spot that makes the most ACE in an
   average August, September or October. It is climatology, so beating it is forecast skill.
3. **See the answer.** The ocean fills with a dot for every spot, 1.5° apart, colored by the
   ACE a storm from there would have made. Tap any dot to see its storm.

The score is **ACE** (accumulated cyclone energy), totaled over the three storms. The game
keeps your best total, including one from the first version of the game. Leaving midway is
safe: a planted storm stays planted, so nobody can look at the answer and start over.

On a random day, always planting in the same corner of the ocean beats reading the maps.
So `migrate/pick_daily.mjs` grows a storm from every spot on 1,620 real dates and keeps
522 on which that corner falls short. Share of the best possible ACE, on average:

| On the chosen dates | Atlantic | East Pacific | West Pacific |
|---|---|---|---|
| The rival (usual spot) | 42% | 36% | 51% |
| The best any one fixed spot can do | 47% | 63% | 63% |
| A simple reader of the next five days | 71% | 65% | 80% |
| A random spot | 17% | 25% | 27% |

The reader beats the rival on every one of these dates, because that is one of the rules
for choosing them. The lists differ in length, so the same three dates do not come round
together again. Storms in the daily are grown alone, so they do not affect each other.

## How a season round works

1. **Read the weather.** Satellite, infrared, wind shear, humidity and ocean limit
   layers, steering winds, and a slider that runs the weather forward up to seven days. Three
   recon flights per game show one storm's next five days. Arrows on the Shear layer show which storms
   are shearing each other, and by how much. A storm that recon has flown moves along
   its path as you look ahead, so you can see what it will meet.
2. **Make the call.** Pick a storm and its peak category. Double one round per game.
3. **Watch the race.** Up to 15 days, with a live close-up of each storm.
4. **Debrief.** Wind speed for all four on one chart, with the shear, humidity,
   ocean and land the selected storm was crossing drawn underneath, in one color scale from
   helps to hurts. Drag it and the globe follows. Then a plain explanation built from the storm's own numbers, a **What if?** that
   regrows the storm with calm winds, moist air or no cold wake, a comparison with the
   real storms of that month, and the chance to plant your own storm in the same weather.

Ways to play: the **daily**, a **season** in the Atlantic, East Pacific, West Pacific or North Indian (6 rounds), or a
**world tour**. The **Storm Lab** is one storm, five sliders and six experiments,
for learning what matters before you play. Its **Inside** view cuts the storm open and shows
the air flowing in along the sea, up the eyewall and out at the top. **Field notes** are short lessons that unlock when you see the
thing happen.

| Season scoring | Points |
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
| `js/daily.js` | The daily: planting, the rival, the answer map, the ACE total |
| `js/days.js` | Dates and rival spots for the daily, written by `migrate/pick_daily.mjs` |
| `js/lab.js`, `js/notes.js` | Storm Lab, field notes |
| `js/stage.js` | Camera, map gestures, tracks, wind particles, live storm windows |
| `js/gfx/shaders.js` | The clouds, lighting, infrared and data layers (GLSL) |
| `js/gfx/look.js` | Turns intensity, shear, core moisture and decay into a storm's appearance |
| `js/gfx/plates.js` | List of the real satellite scenes, written by `migrate/build_clouds.py` |
| `js/gfx/globe.js` | WebGL plumbing: textures, passes, viewports, snapshots |
| `js/gfx/slice.js` | The Storm Lab's cutaway: a storm sliced through the middle, with moving air |
| `js/ui/portrait.js` | Small still pictures of storms for the summary and field notes |
| `js/sim/era5.js` | Loads and samples the data pack |
| `js/sim/model.js` | Track and intensity model |
| `js/sim/env.js` | Packs the weather for the GPU |
| `js/sim/deal.js` | Basins, seasons, and choosing four storms worth arguing about |
| `js/sim/survey.js` | Where a storm may be planted, and what every spot on the map would make |
| `js/sim/story.js` | Explains a finished storm in words, from its numbers |
| `js/score.js`, `js/share.js`, `js/leaderboard.js` | Points, links and picture cards, optional global board |
| `styles.css` | Layout per screen, driven by `body[data-screen]` |

Everything the player sees behind the interface is one WebGL canvas. Screens never draw:
they set state on `Stage` and leave transparent holes (`#frame`, `.win`) that the globe
and the storm close-ups are aimed at. Resolution drops automatically when frames run long.

### How the storms are drawn

The clouds are real and the storms are not. `assets/clouds/` holds 55 scenes of real tropical
cyclones over open ocean, seen by NOAA's GOES-16, 17 and 18 between 2019 and 2024: visible
reflectance (0.64 µm) and cloud-top temperature (10.3 µm), centered, cleaned of sun glint and stretched so the core
keeps the most pixels. The scenes are sorted by stage of life, much as an analyst would with the Dvorak
technique: depression, curved bands, dense overcast, ragged eye, clear eye, sheared,
turning extratropical, spinning down.

Each frame, a shader rebuilds every storm from up to four of those scenes, chosen and mixed by
`js/gfx/look.js` from the simulated wind, shear, core moisture, latitude and decay:

- The colder cloud wins the mix, pixel by pixel, so blends keep their texture.
- Scenes turn so that their thunderstorms lean **downshear**, using the real shear direction at the storm.
- The picture is spun, fastest at the core, and the eye is resized to suit the storm.
- **Eyewall replacement** adds a second ring that closes in, with a gap inside it, and leaves
  a wide eye behind. **Land and cool water** warm the tops and break up the shield.
- **Fine detail is added close up.** The scenes run out of pixels when a storm fills the screen, so faint spiral
  streaks on high cloud, small cumulus and close-up ground texture are generated. They follow the real picture but are not data.
- **The picture has inertia.** Shear, landfall and decay reshape a storm's cloud over about half a day, so scenes
  dissolve rather than flip. Where two scenes overlap the colder cloud top wins, because a plain average looks like fog. This only affects the drawing.
- The four storms of a round never share a scene. The debrief says whose clouds you are looking at.

The sky between the storms is four storm-free Pacific days joined into one picture that is
true to latitude. Each join follows the path where the two days differ least, so no seam shows. For each place the shader tries four longitudes of it, favors the ones whose
cloudiness fits that day's humidity and vorticity, blends them along wandering, frayed joins (sparing warm seas the honeycomb decks of cold
water), and lets the real steering wind carry them.
Each round's date also shifts the picture in longitude, so no two rounds start under the same sky.

The visible view lights that cloud by height and brightness. The infrared view is a real
brightness temperature. Rotation is slowed down so it can be seen, which the game says, and storms are
enlarged a little on phone-sized maps so they can be read.

**The window seat.** The home screen, the reveal, the summary, the share cards and the Storm Lab's
"From the side" view lean the camera over and look across the storm. The same shader is built a
second time for this (`#define TILT`). One pass works out how much sun every cloud column gets. Then
each line of sight goes down through the cloud and adds up what it passes, so tall towers are solid,
cirrus is a veil you can see through, and edges are soft. Cloud heights come from the satellite
temperatures and are **stretched 1.5 times**, because at true scale a hurricane is as thin as a coin.
The sun stands low in the west, and on the home screen and in the reveal the camera looks toward it: clouds cast
real shadows across each other, hollows such as the eye see less of the sky, the water mirrors the sun by the
Fresnel law, and the horizon turns amber, then pale, then blue where the sun is setting. Tall cloud near the camera
gets generated domes, patchy as in photographs from orbit; that relief is finer than the satellite pictures and is not data. A last pass, `LENS`, treats the picture as a camera would: it smooths the hard
outlines of tall cloud, lets the brightest parts glow a little, and softens the far, hazy edge. Devices
that cannot keep up skip it. At dusk tall clouds
now and then flicker with lightning; that part is decoration, and it is off for people who prefer
reduced motion.

**The cutaway.** "Inside" in the Storm Lab is a diagram, not a simulation, and it is the one place
where the clouds are not satellite pictures. The shapes follow what is known of real storms: an
eyewall that leans outward and tightens as the storm strengthens, a cloud shield near 12 to 15 km,
rainbands, sinking air in the eye, and with shear a tilted core that loses its cloud on the upshear
side. The Lab's wind, shear, humidity, sea temperature, forward speed and position drive it live.
Air is stretched about ten times in height, and the sea much more. Parcel speeds are for show.

## Physics

- **Track.** Beta-and-advection. The storm rides a deep-layer wind (0.14·V850 + 0.38·V700 +
  0.10·V500 + 0.18·V400 + 0.07·V200) plus a beta drift of 1.8 m/s west and 0.3 m/s north,
  whose westward part is halved by 35°N. Midpoint steps of 3 hours, on daily winds.
- **Intensity.** FAST (Emanuel 2017, *Nat. Hazards* 88, 779–796), two coupled equations for
  the wind `V` and the moisture of the storm's core `m`, stepped hourly:

  ```
  dV/dt = Ck/2h · [ αβ·Vp²·m³ − (1 − γm³)·V² ]
  dm/dt = Ck/2h · [ (1 − m)·V − χ·S·m ]
  ```

  Shear `S` lets outside air into the core and `χ` grows as that air gets drier (600 hPa
  humidity), so shear and dry air do the most damage together, and with a lag. `α` is ocean
  cooling: a strong or slow storm over a thin warm layer stirs up cold water and weakens
  itself. Over land the wind decays after Kaplan and DeMaria (1995).

  The equations, the ocean term and h, ε and κ are as published. Four things are not: `χ`
  varies with humidity (1.55 at 60%, where the paper uses a constant 2.2), the exchange
  coefficient is 1.05 × 10⁻³ rather than 1.2 × 10⁻³, the pack's potential intensity is scaled
  by 1.35, and shear has a floor of 1.6 m/s. Those were set by the fit described below. A fifth was not fitted:
  above 22 kt of shear the incoming air counts as progressively drier than it is, up to the dryness of 67%
  humidity at 48 kt. Without it, a storm in saturated air would shrug off any shear at all. It leaves the scores below unchanged.
- **Eyewall replacement.** After 20 to 60 hours at 100 kt or more in under 20 kt of shear, a
  second eyewall forms and for 36 hours cuts the storm's heat supply, by up to 35%. The
  waiting time is drawn from the storm's birthplace, so when it happens is luck, as it nearly
  is in real forecasts. The settings come from best tracks: 27% of real storms that reached
  115 kt weakened by 10 kt or more over open water and then won it back. The model gives 29%
  with these cycles and 16% without.
- **Neighbors.** Storms within 1,400 km push each other counter-clockwise, by an
  amount measured from real pairs: about 1.5 m/s at 870 km from a 65 kt storm, more when
  closer or stronger. A storm also leaves a cold wake, up to about 1.5 °C, that fades over about
  12 days, and another storm crossing it loses about 15% of its potential intensity per
  degree. Two storms that come within 250 km merge.
- **Shear between storms.** A storm's winds run counter-clockwise near the sea and clockwise and
  outward aloft, and that difference is wind shear for anything nearby. How much was measured in ERA5
  around 14,000 storm-days: 600 km from a 65 kt storm it is about 12 kt clockwise and 5 kt outward,
  about half that at 1,500 km, and it grows with the square root of the storm's wind. Inside about 700 km
  it is mostly the low-level swirl, beyond that mostly the outflow. It is added to the background shear as
  a vector and fades out by 2,000 km. It can add shear but never cancel it, because the real storms
  below gained nothing where the two were opposed.
- **Birthplaces.** Seeds are drawn from climatological hot spots, then thinned with a
  ventilation index (Tang and Emanuel 2012), because real storms form where shear and dry
  air do about a third of the damage they do at a random warm spot. None is dealt in more than 40 kt of shear.
- **Deterministic.** The same date and place always grow the same storm, so the daily is
  fair and a shared link replays exactly. A storm takes under 1 ms.
- **Not modeled:** trough interaction, any effect of a storm's size on its strength, and a
  storm's strength feeding back on its own track. This is a teaching game, not guidance.

### How good is it?

The constants were fitted to real storms from even years (IBTrACS, June to December
1991–2020, four basins). `migrate/validate_model.mjs` then grows each storm from its first
35 kt fix, using nothing about the real storm after that. For the 826 storms of odd years:

| | Previous version | This version |
|---|---|---|
| Track error at 48 / 72 / 120 h | 377 / 546 / 895 km | 265 / 382 / 643 km |
| Wind error at 48 / 120 h | 21 / 27 kt | 21 / 25 kt |
| Peak wind, correlation with reality | 0.67 | 0.70 |
| The same, Atlantic only | 0.56 | 0.65 |
| Peak wind, 50th / 90th percentile (real: 70 / 130 kt) | 66 / 120 kt | 72 / 121 kt |
| 24 h periods with rapid intensification (real: 7.9%) | 7.0% | 6.9% |

Both track rows use winds with the real storms removed. That matters: ERA5 contains the real
storms, and a vortex tows whatever sits inside it, so the previous version looked better than
it was (355 km at 48 h) when tested on winds that still held them. Its wind and peak rows were
scored that way and are flattered too.

What was tried for this version, scored on the same held-out years:

| Idea | Effect | Kept |
|---|---|---|
| Deep-layer steering | 72 h track error 546 → 380 km | yes |
| Neighbors steering each other | 72 h track error −4% for the 96 storms with a neighbor within 1,300 km, −13% for the 32 within 900 km | yes |
| Shear between storms | on real tracks, storms with a neighbor within 1,500 km: wind error −1.6 kt (95% range −2.6 to −0.6), average bias +9.6 → +4.9 kt | yes |
| Crossing cold wakes | wind errors 0.1–0.5 kt smaller for storms that crossed one | yes, small |
| Eyewall replacement | no change in error, realistic weaken-and-recover cycles | yes |
| Daily instead of monthly potential intensity | peak correlation 0.755 → 0.764 on real tracks | no, not worth the data |

The shear between storms has its own check, `migrate/validate_neighbors.mjs`, because the storms above are
grown one at a time. Its strength was measured from even years (`migrate/measure_neighbor_shear.py`), not
tuned on the winds, but the rule that it never cancels background shear was chosen after seeing both halves
of the record.

This is not a forecast score: the weather comes from reanalysis, so the model knows the
winds that actually followed.

The Storm Lab uses the same equations with an empirical potential intensity from sea
temperature (DeMaria and Kaplan 1994) and a typical tropical ocean.

## Data

`data/` holds June to December 1991–2020, 0–60°N, all longitudes. A round downloads one
month: 0.8 MB the first time, about 0.4 MB after that.

| Folder | What | Built by (in [`migrate/`](migrate/)) |
|---|---|---|
| `air` | Daily steering wind, 200–850 hPa shear vector and 600 hPa humidity, 2° (ERA5) | `build_physics_pack.py` |
| `ocean` | Monthly mixed-layer depth and stratification, 1° (NOAA UFS replay) | `build_physics_pack.py` |
| `mpi` | Potential intensity for each month, 1° (ERA5) | `build_mpi_pack.py` |
| `sst`, land mask | Monthly SST climatology, 0.1° land mask | `build_nh_pack.py`, `build_landmask.py` |
| `climo.json` | IBTrACS percentiles for the debrief | `build_climo_percentiles.py` |
| `shear`, `steeru`, `steerv` | Used by the previous version of the game, not by this one; safe to delete (780 MB) once this one is live | `build_nh_pack.py` |

The real storms of each day are taken out of the winds and humidity (`build_physics_pack.py`
subtracts the mean circulation and the moist core around every best-track position), so they
do not disturb the invented ones. The dealer only draws months listed in `data/manifest.json`, so a smaller
pack works for testing. Point elsewhere with `window.SEEDSTORM_DATA = { base: 'https://…' }`.

`assets/earth/` is built by `migrate/build_earth.py` from NASA Blue Marble, NASA Black
Marble, and Natural Earth coastlines and shaded relief. Land color is stored small and fine
detail in one extra channel, much as a JPEG does it. The sea is painted as it looks from
space, an even dark blue with turquoise only over the shallowest banks.

`assets/earth/land/` holds a sharper picture of the land around each ocean (1.3 to 2.9 km per pixel) with its own coastline,
built by `migrate/build_land.py` from the ESA WorldCover 2021 Sentinel-2 composite and matched in tone to
the world picture. A round fetches only the one it needs (about 0.4 MB), after it has started, and it fades in. Devices
set to save data keep the world picture.

`assets/clouds/` and `js/gfx/plates.js` are built by
`migrate/build_clouds.py`, which reads the GOES archives on Amazon S3 directly.

## Leaderboard (optional)

Without it, scores stay on the device. To turn on the global board, run
[`supabase_setup.sql`](supabase_setup.sql) and then [`supabase_v2.sql`](supabase_v2.sql) in
the Supabase SQL editor; the URL and publishable key are in `index.html`. Version 2 keeps
its boards in its own table, `forecasts`: ACE to the nearest whole number for each daily,
points for each season. The original `scores` table of ACE totals is left as it was. The board is always off on `localhost`.

## Credits

Contains modified Copernicus Climate Change Service information (ERA5), partly by way of
WeatherBench 2 (Google Research). Upper-ocean climatology from the
[NOAA UFS replay](https://psl.noaa.gov/data/ufs_replay/) (NOAA PSL, CC BY 4.0). IBTrACS from
NOAA NCEI, storm names from HURDAT2. Cloud imagery from NOAA GOES-16, 17 and 18, in the
public domain. Blue Marble and Black Marble from NASA. Regional land: © ESA WorldCover project 2021 / Contains
modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0). Coastlines and
relief from Natural Earth. Typeface:
Archivo, under the SIL Open Font License (`assets/fonts/OFL.txt`).
