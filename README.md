# NN-Auto-Car

**Evaluation of neuroevolutionary control strategies for autonomous driving in complex road topologies**

Capstone project, IN26-S3-CS5998 · Master of Data Science & Artificial Intelligence, University of Moratuwa
Adhikari A.M.N.D.S. (Deeghayu Suwahas Adhikari) · 258722D

[Live demo](https://auto-car-demo.netlify.app/) ·
[Milestone 2: Technical Checkpoint (PDF)](Docs/Milestone%202%20-%20Technical%20Checkpoint.pdf) ·
[Milestone 1: Project Definition (PDF)](Docs/Milestone%201%20-%20Project%20Definition.pdf) ·
[Final report (PDF)](reports/final-report.pdf) ·
[Final report, IEEE layout (PDF)](reports/final-report-ieee.pdf) ·
[Demo video (MP4, 4:55)](reports/final-demo-video.mp4) ·
[Development log](Docs/DEVELOPMENT_LOG.md)

<p align="center"><img src="experiments/figures_v3/fig_v3_system.svg" alt="System architecture: data pipeline, per-frame agent loop, learners and the headless evaluation" width="760"></p>

## Overview

A car with five range beams and four on/off actuators (forward, left, right, reverse) drives
on a real OpenStreetMap road network: Kadawatha, Sri Lanka, 231 km of road. The question is
how far along the network a controller evolved by a genetic algorithm (GA) gets before it fails,
and how that compares with rule-based controllers given the same sensing and actuators.

Everything is written from first principles in plain JavaScript: the multilayer perceptron
(forward pass, backpropagation, Adam), the GA, DAgger, a Double DQN, the OpenStreetMap
importer, the geometry and the renderer. There is **no machine-learning framework, no game
engine and no build step**. The same sources run in the browser and, unchanged, in a seeded
headless Node runner that produces every result in this repository.

## Key results

40 held-out test poses in Kadawatha, 180 s each; learned controllers are averaged over their training seeds at each pose; 95% bootstrap intervals in brackets. Method, statistics and the remaining controllers: [Milestone 2 document](Docs/Milestone%202%20-%20Technical%20Checkpoint.pdf).

| Controller | Route progress (m) | Collisions | Distance between failures (m) | Colombo, unseen (m) |
|---|---|---|---|---|
| Autopilot (privileged: reads the map) | 1,746 [1,633, 1,852] | 0% | 68,950 | 1,846 |
| **GA-G (improved method)** | 1,051 [887, 1,225] | 76% | 1,423 | 866 |
| FSM, tuned | 1,009 [809, 1,196] | 83% | 1,271 | 931 |
| PID, tuned | 755 [560, 952] | 90% | 868 | 714 |
| GA, Milestone 1 (roulette) | 514 [392, 657] | 96% | 539 | 454 |
| DAgger (FSM teacher) | 482 [333, 652] | 97% | 500 | 446 |
| Double DQN | 66 [43, 91] | 30% | 221 | – |
| Random network | 43 [28, 62] | 21% | 209 | 57 |

- **The Milestone 1 GA memorises its training road.** Its champions reach 1,655 m from the training start but 514 m from held-out starts.
- **GA-G generalises.** It trains from random starts kept at least 250 m from every held-out pose, scores each genome on three starts and picks the champion on validation poses. On the test poses it adds +538 m [+400, +676] over the Milestone 1 GA (Wilcoxon p < 0.001 after Holm, Cliff's δ 0.59), and it is not significantly different from the tuned FSM (+42 m, p 0.63).
- **It transfers to an unseen city.** In Colombo Fort it drives 866 m against 454 m for the Milestone 1 GA (+412 m, p < 0.001).
- **Crashes cluster at junctions.** 61% of the Milestone 1 GA's crashes happen within 15 m of a junction, where 21% of the road is (relative risk 2.9 [2.4, 3.3]).

## Quick start

Double-click `index.html`. Everything runs from the file system: the Kadawatha and Colombo
maps are bundled, so no server and no internet connection are needed. Cars start learning as
soon as the map loads, and the browser keeps the best network of each mode. The base map,
place search, loading another place and loading roads beyond the first area need internet.

A local server works too: `python3 -m http.server 8000`, then open http://localhost:8000.

## Reproducing the results

Requirements: Node.js 22 or newer (no packages; `package.json` lists the scripts only) and,
for the PDFs, Google Chrome. Results were produced on Node v24 with an Apple M5 (10 cores,
16 GB), CPU only.

```bash
node tests/selfcheck.js                 # tests (about 5–8 min; add an area, e.g. "route", for one file)
node experiments/v3/run.js              # the whole protocol, V0–V9 (hours of CPU; --smoke for a quick run)
node experiments/v3/run.js --only=V7,V4 # one or more experiments
node experiments/v3/eda.js              # V8, exploratory data analysis (about 30 s)
node experiments/v3/failures.js         # V10, where and how held-out runs end
node experiments/v3/makeFigures.js      # every figure in experiments/figures_v3
node report/checkpoint/build.js         # Docs/Milestone 2 - Technical Checkpoint.pdf
node report/build.js                    # reports/final-report.pdf and final-report-ieee.pdf
```

| Experiment | What it measures | Output |
|---|---|---|
| V0 | Road network statistics; the seeded validation and test poses | `results_v3/v0_world.json` |
| V1 | FSM and PID grids tuned on the validation poses; random network; autopilot | `v1_baselines.json` |
| V2 | GA operators: roulette (Milestone 1), tournament, clone-and-mutate; determinism | `v2_ga_operators.json` |
| V3 | DAgger, the hybrid (DAgger then GA) and Double DQN | `v3_extensions.json` |
| V4 | Every controller on the 40 test poses: six metrics, CIs, paired and all-pairs tests | `v4_heldout.json` |
| V5 | Ablations: network size, activation, mutation σ, beam count | `v5_ablations.json` |
| V6 | Route following on 2–3 km destination routes | `v6_routes.json` |
| V7 | Generalisation-aware GA (GA-G) and its components | `v7_generalisation.json` |
| V8 | Exploratory data analysis: preprocessing funnel, networks, poses, sensor and action data | `v8_eda.json` |
| V9 | Transfer: every controller on 40 poses in Colombo Fort, without retraining | `v9_transfer.json` |
| V10 | Termination causes; crashes near junctions against the road's base rate | `v10_failures.json` |

**Reproducibility checklist** (Student Guide, Appendix A):

- **Dependencies:** none beyond Node.js and a browser; `package.json` pins Node ≥ 22.
- **Hardware:** recorded in `experiments/results_v3/run_manifest.json`.
- **Seeds:** master 2026; GA and DAgger seeds 11, 22, 33, 44, 55; ablations and Double DQN 11, 22, 33; poses 2026 ^ 0x5eed. Each training job runs in its own process seeded by the job, so results do not depend on the number of parallel jobs. Re-runs reproduce histories and champions exactly.
- **Data:** `maps/bundled/kadawatha.js` (OpenStreetMap, fetched 27 September 2026, ODbL); `tools/fetchOsm.js` refreshes it.
- **Splits:** 1 training start (V2) or a training pool kept ≥ 250 m from every held-out pose (V7), 20 validation poses, 40 test poses, 40 Colombo transfer poses.
- **Preprocessing:** every step and parameter in V8 and in the Milestone 2 document (§2).
- **Hyperparameters and architecture:** `core/config.js` (defaults = Milestone 1) and the `config` block of each result file.

## How it works

- **Data:** the importer clips the OpenStreetMap extract, fuses nodes closer than 1.5 m,
  simplifies with Douglas–Peucker at 1.5 m, repairs near-miss junctions within 8 m, keeps the
  largest connected component and normalises one-way, level and speed-limit attributes. The
  world turns every road into a 10 m envelope and takes their union per level and per 500 m
  cell (36,622 border segments in a 25.6 m spatial grid).
- **Sensor:** five LiDAR beams fanned over 90°, 22 m (220 px) long; each returns 1 − t for the
  nearest road edge at fraction t of the beam, or 0.
- **Actuators:** forward, left, right, reverse, each on or off. Left and right together cancel;
  forward overrides reverse.
- **Network:** 5-12-10-4 multilayer perceptron (246 weights and biases) of logistic units
  thresholded at 0.5.
- **Fitness:** the furthest distance along the road network from the start node (Dijkstra,
  interpolated on the nearest road segment).
- **Runs end** on collision, stalling, sustained reversing, speed oscillation or 20 s without
  new ground (and at the time cap in experiments).
- **Road:** uniform 10 m wide; with speed limits on (the default) the road's limit is the car's
  top speed.

| Mode | Kind | What it does |
|---|---|---|
| Neuroevolution | Milestone 1 core | 100 cars per generation; roulette-wheel selection, uniform crossover, Gaussian mutation, elitism. The v2.1 clone-and-mutate operator is kept as a comparator. |
| Rule-based FSM / PID | Milestone 1 baselines | Hand-written controllers on the same five beams and four actuators, tuned on validation poses. |
| Imitation learning | Extension | DAgger: a teacher labels the states the cars visit; the network learns the actuator choices by backpropagation (binary cross-entropy, Adam). |
| Deep RL (DQN) | Extension | Double DQN with experience replay; parallel cars share one network. |
| Hybrid | Extension | Imitation pre-training, then evolution fine-tunes the student. |
| Autopilot | Teacher, privileged | Map-aware pure-pursuit driver that follows the route. |
| Drive yourself / Showcase | — | Keyboard driving; replay of a saved or pretrained network. |

Every learning mode starts from a network trained headlessly on Kadawatha
(`simulation/pretrained.js`, made by `tools/pretrain.js`). With directions, neuroevolution,
hybrid and showcase start from a route-following champion (9-12-10-4, tanh) instead.

## World map and directions

- **Zoom** from street level out to the whole world. Views wider than 25 km show the base
  map, the cars as dots, the route and its pins.
- **Base map** (Settings → Base map): CARTO, following the light or dark theme, once a free
  key is set (Settings → CARTO key, kept in your browser; a host can also provide one as
  `window.NNAC_CARTO_KEY`, so the key never has to be committed); OpenStreetMap's own tiles
  when the app is opened from a web address; or none. Until then the Humanitarian map from
  OpenStreetMap France shows.
- **Roads load in squares** of 0.025° (about 2.8 km): full detail for what the view shows once
  the camera rests, around the followed car and around each point of a route, and main roads
  along each leg. New roads join the running world without a restart. Squares are kept in the
  browser (IndexedDB), so a place loads instantly the next time.
- **Directions** (Map tab): From (A), up to eight stops and To (B), each with search as you
  type, "Your start" or "Choose on map". Routes are the **fastest at the speed limits**
  (Settings → Route to a destination: fastest or shortest), so a trip takes an expressway when
  that saves time: before a trip loads, one light request fetches the expressway and trunk
  network around it, and when a detour over it is faster, the main roads to, along and from
  it load too. The summary shows each leg's km and driving time. Cars and the autopilot drive
  the legs in order; reaching B ends the run as "Arrived". From code:
  `engine.setRoute({ from, stops, to })`, `engine.getRoute()`, `engine.clearRoute()`.
- **Limits:** a route spans at most 80 km with up to 8 stops; about 1,500 km of road stay
  loaded (the least recently needed go first). The public Overpass servers are slow and
  rate-limited: a square takes from a few seconds to a few minutes, and a failed download is
  retried. The bundled Kadawatha and Colombo maps need no download.

## Options beyond Milestone 1

Switchable in the app (Settings, `G`). Speed limits and loading roads as you go are on by
default; the rest is off:

- **Places:** any Sri Lankan town or address (or worldwide), area radius up to 4 km; roads
  beyond it load in squares.
- **Destination task:** reach a goal, through stops if given, or a new route every generation
  ("Route each generation"), which trains cars that generalise instead of memorising one road.
- **Navigation input:** turn-by-turn direction of the route and its sharpest turn in the next
  40 m or 3 s, or only a compass to the destination.
- **Traffic rules:** speed limits from OpenStreetMap `maxspeed` tags, otherwise Sri Lankan
  defaults by road class (expressway 100 km/h, trunk 70, primary 60, secondary and tertiary
  50, residential 40, lanes 20); drive on the left (Sri Lanka) or right with lane markings.
- **Real road network:** bridges and tunnels are separate levels; the heads-up display names
  the road type and its route number.
- **Learning:** extra inputs (speed), other network sizes and activations, reward for speed,
  missed-turn recovery; a live network editor in the Brain tab.

## Controls

Space pause · `.` single step · `[` `]` slower / faster · F follow · T theme · `\` sidebar ·
`1` `2` `3` sections · G settings · `?` all shortcuts · arrows / WASD drive (Drive yourself).
Click a car to follow it; drag to pan; scroll or pinch to zoom; press and hold (or
right-click) to set the start or destination or add a stop.

## Deploying

The app is a static site: upload the folder as it is (Netlify, Vercel with framework
"Other" and no build command, or GitHub Pages from the repository root). All paths are
relative and match the file names' case.

## Repository layout

| Path | Contents |
|---|---|
| `index.html`, `main.js`, `core/`, `ui/`, `style.css` | The browser app: engine, settings schema, panels, camera, base map, charts |
| `simulation/` | World, vehicle, LiDAR, driving task, autopilot, baselines, network, trainers |
| `utils/` | Geometry, spatial index, road graph, route fields, OpenStreetMap import and map squares, place search |
| `maps/` | Place presets and the bundled Kadawatha and Colombo extracts |
| `experiments/v3/` | The evaluation: runner (V0–V7, V9), EDA (V8), failure analysis (V10), figures |
| `experiments/results_v3/`, `experiments/figures_v3/` | Result files and figures of the current simulator |
| `experiments/legacy_v2.1/`, `experiments/results/`, `experiments/figures/` | The frozen v2.1 simulator and its results, kept so the earlier report stays reproducible (`node experiments/runExperiments.js`) |
| `tests/` | Dependency-free test runner and checks |
| `tools/` | Map download, pretraining and a screenshot cropper |
| `report/` | Sources of the final report and of the Milestone 2 document (`report/checkpoint/`) |
| `reports/`, `Docs/` | The final report (PDF, in two layouts), the demo video with English subtitles, and the milestone submissions |

## Citation

See `CITATION.cff`.

## Data and credits

Road, building and land-use data © OpenStreetMap contributors, available under the Open
Database Licence (https://www.openstreetmap.org/copyright). Base map tiles: Humanitarian style
by the Humanitarian OpenStreetMap Team (HOT), hosted by OpenStreetMap France; © CARTO when
CARTO is chosen. Place search by Photon (komoot) and Nominatim. The app shows the tile credit
on screen.

| Outside resource | Used for | Without it |
|---|---|---|
| Overpass API (overpass-api.de; mirrors maps.mail.ru, overpass.kumi.systems) | Road networks: new places and map squares | Bundled Kadawatha and Colombo, and cached squares, still work |
| Map tiles (HOT via OpenStreetMap France; CARTO with a free key; OpenStreetMap) | Base map under the roads | Only the loaded roads show |
| Photon, Nominatim | Place search | Quick picks and "Choose on map" still work |
| Google Fonts "Inter" | Typeface | Falls back to the system font |
