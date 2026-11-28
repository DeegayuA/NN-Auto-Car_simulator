# NN-Auto-Car — Neuroevolutionary Autonomous Driving on Sri Lankan Roads

Capstone project, CS5998 (IN25-S3-CS5998) — MSc Data Science & Artificial Intelligence,
Department of Computer Science and Engineering, Faculty of Engineering, University of Moratuwa.

**Author: Deeghayu Suwahas Adhikari — 258722D**

A browser-based 2D autonomous-driving simulator built from first principles: a hand-written
multilayer perceptron with backpropagation and Adam, a hand-written genetic algorithm, a
kinematic car with a ray-cast range sensor, and real road networks from OpenStreetMap —
**no machine-learning framework and no game engine**. The default world is
**Kadawatha, Sri Lanka**; Colombo and any other place can be loaded. A base map covers the
whole world, roads load square by square as you look around, and directions send the cars
through up to eight stops.

---

## Quick start

Double-click `index.html`. Everything runs from the file system: the Kadawatha and Colombo
maps are bundled, so no server and no internet connection are needed. The base map, place
search, loading another place and loading roads beyond the first area need internet.

A local server works too: `python3 -m http.server 8000`, then open http://localhost:8000.

## Built from scratch

Everything that drives, learns and draws is plain JavaScript written for this project:
the neural network (forward pass, backpropagation, Adam), the genetic algorithm, DAgger,
Double DQN, the car physics, the LiDAR ray casting, route finding (Dijkstra), polygon
union for the road surface, the OpenStreetMap parser, the map projection and tile drawing,
and the canvas renderer.
**No libraries (no map library either), no machine-learning framework, no pretrained
models from elsewhere, no build step.** The networks in `simulation/pretrained.js` were
trained by this code (`tools/pretrain.js`).

Outside resources, none of them code:

| Resource | Used for | Without it |
|---|---|---|
| OpenStreetMap data via the Overpass API (overpass-api.de; mirrors maps.mail.ru and overpass.kumi.systems) | Road networks: new places and map squares | Bundled Kadawatha and Colombo, and squares already cached, still work |
| Map tiles: Humanitarian style (HOT) hosted by OpenStreetMap France; CARTO (with a free key); OpenStreetMap | Base map under the roads | Only the loaded roads show |
| Photon (photon.komoot.io) | Search as you type | Nominatim answers a search you submit |
| Nominatim (nominatim.openstreetmap.org) | Place search fallback | Quick picks and "Choose on map" still work |
| Google Fonts "Inter" | Typeface | Falls back to the system font |
| Node.js (built-in modules only) | Tests and data scripts | Not needed to run the app |
| Google Chrome (headless) | Printing the report PDFs | Not needed to run the app |

## Deploying

The app is a static site: upload the folder as it is.

- **Netlify:** drag the folder onto app.netlify.com/drop, or connect the repository with no
  build command and publish directory `.` (the repository root).
- **Vercel:** import the repository, framework preset "Other", no build command, output
  directory `.`.
- **GitHub Pages:** Settings → Pages → deploy from the main branch, root folder.

All paths are relative and match the file names' case, so it works the same on a
case-sensitive Linux host. Search, road downloads and map tiles call the public services
above straight from the browser; they allow this with fair use (typeahead waits for a
250 ms pause in typing and cancels stale requests; Nominatim is only asked for a search you
submit).

## World map and directions

- **Zoom** from street level out to the whole world. Views wider than 25 km show the base
  map, the cars as dots, the route and its pins.
- **Base map** (Settings → Base map): CARTO, following the light or dark theme, once a free
  key is entered (Settings → CARTO key); OpenStreetMap's own tiles when the app is opened
  from a web address; or none. Until then the Humanitarian map from OpenStreetMap France
  shows.
- **Roads load in squares** of 0.025° (about 2.8 km): full detail for what a view up to
  6 km wide shows, once the camera rests; around the followed car (800 m); around each point
  of a route; and main roads along each leg (1.5 km either side, 4 km where that doesn't
  connect). The new roads join the running world without a restart. Squares are kept in the
  browser (IndexedDB), so a place loads instantly the next time. Views more than 60 km from
  the first area offer "Load this area", which makes a new map there.
- **Directions** (Map tab): From (A), up to eight stops (1, 2, …) and To (B), each with
  search as you type, "Your start" or "Choose on map"; reorder, swap, or press and hold on
  the map to add a stop. "Get directions" loads the roads, switches the task to reaching the
  destination by that route every generation (with the route and speed inputs, and the
  route-following champion in neuroevolution, hybrid and showcase) and shows the km of each leg. Cars and the
  autopilot drive the legs in order; reaching B ends the run as "Arrived". The route is
  saved per place and restored on reload. From code: `engine.setRoute({ from, stops, to })`,
  `engine.getRoute()`, `engine.clearRoute()`.
- **Search** (Photon) is biased to the middle of the map and kept to Sri Lanka unless
  "Search outside Sri Lanka" is on. A result can be loaded as the map ("Go there"), become
  the destination or be added as a stop.
- **Limits:** a route spans at most 80 km (straight line between any two of its points)
  with up to 8 stops; beyond the first area at most 40 full-detail and 400 main-road
  squares, and about 1,500 km of road in all, stay loaded (the least recently needed go
  first); a new place covers up to 4 km around its centre. The public Overpass servers are slow and rate-limited: a square takes
  from a few seconds to a few minutes, and a failed download is retried after a minute.
  Opened as a file, the app asks the maps.mail.ru mirror first, because overpass-api.de
  turns away pages without an origin.

## What the cars do

The defaults follow the Milestone 1 project definition:

- **Sensor:** five LiDAR beams fanned over 90°, 22 m (220 px) long; each returns 1 − t for the
  nearest road edge at fraction t of the beam, or 0.
- **Actuators:** four binary controls — forward, left, right, reverse. Left and right together
  cancel; forward overrides reverse.
- **Network:** 5-12-10-4 multilayer perceptron (246 parameters) of logistic units thresholded
  at 0.5.
- **Task:** drive as far as possible. Fitness is the distance along the road network from the
  start node (Dijkstra, interpolated on the nearest road segment).
- **Runs end** on collision, stalling, sustained reversing or speed oscillation, or after 20 s
  without new ground.
- **Road:** uniform 10 m (100 px) wide, 60 km/h top speed (with speed limits off; they are on by
  default, see Traffic rules below).

## Modes

| Mode | Kind | What it does |
|---|---|---|
| Neuroevolution | Milestone 1 core | 100 cars per generation; roulette-wheel selection, uniform crossover, Gaussian mutation, elitism. The v2.1 clone-and-mutate operator is kept as a comparator. |
| Rule-based FSM / PID | Milestone 1 baselines | Hand-written controllers on the same five beams and four actuators. |
| Imitation learning | Extension | DAgger: a teacher labels the states the cars visit; the network learns the actuator choices by backpropagation (binary cross-entropy, Adam). |
| Deep RL (DQN) | Extension | Double DQN with experience replay; parallel cars share one network. |
| Hybrid | Extension | Imitation pre-training, then evolution fine-tunes the student. |
| Autopilot | Teacher | Map-aware pure-pursuit driver that follows the route. |
| Drive yourself / Showcase | — | Keyboard driving; replay of a saved or pretrained network. |

Every learning mode starts from a network trained headlessly on Kadawatha (`simulation/pretrained.js`),
and the browser saves and reloads your own network per mode. With directions, neuroevolution,
hybrid and showcase start from a route-following champion (9-12-10-4, tanh) instead.

## Options beyond Milestone 1

Switchable in the app. Speed limits and loading roads as you go are on by default; the rest
is off:

- **Places:** any Sri Lankan town or address (or worldwide), area radius up to 4 km; roads
  beyond it load in squares (see World map and directions).
- **Destination task:** reach a goal, through stops if given; set start and destination
  anywhere on the map, or a new route every generation ("Route each generation").
- **Navigation input:** turn-by-turn direction of the best route and its sharpest turn in the
  next 40 m or 3 s, or only a compass to the destination so each car finds its own way.
- **Traffic rules:** speed limits from OpenStreetMap `maxspeed` tags, otherwise Sri Lankan
  defaults by road class (expressway 100 km/h, trunk 70, primary 60, secondary and tertiary 50,
  residential 40, lanes 20); the limit is the car's top speed and it brakes down when it enters a slower
  road. Drive on the left (Sri Lanka) or right with lane markings.
- **Real road network:** bridges and tunnels are separate levels, so a car can't turn onto a
  road that passes over or under it; the heads-up display names the road type (Expressway,
  A-road, B-road, …) and its route number.
- **Learning:** extra inputs (speed), other network sizes and activations, reward for speed,
  missed-turn recovery.
- **Live network editor** (Brain tab): drag a slider per hidden layer, add or remove layers,
  change the activation, the number of beams or the inputs. The network keeps what it has
  learned: new neurons and inputs start silent, so the car drives the same until it learns
  to use them.

## Controls

Space pause · `.` single step · `[` `]` slower / faster · F follow · T theme · `\` sidebar ·
`1` `2` `3` sections · G settings · `?` all shortcuts · arrows / WASD drive (Drive yourself).
Click a car to follow it; drag to pan; scroll or pinch to zoom (out to the whole world);
press and hold (or right-click) to set the start or destination there or add a stop. The
start, stops and destination are remembered per place.

## Tests

```bash
node tests/selfcheck.js            # everything (≈ 4 min; learning checks included)
node tests/selfcheck.js route      # one area: brain, geocoder, geometry, learning, osm, route, world
```

The checks cover the geometry, OpenStreetMap import and map squares, the map projection,
incremental road-surface updates, place search, gradient checks for the network, route
fields and routes with stops, vehicle rules, the autopilot, and that every learning mode
measurably improves.

## Regenerating data

```bash
node tools/fetchOsm.js kadawatha   # refresh a bundled extract (needs internet)
node tools/pretrain.js             # retrain the shipped networks (≈ 20 min, CPU)
```

## Final report

The report PDFs in `reports/` describe v2.1 of the simulator and are being updated for this
version.

| Report | Layout |
|---|---|
| [final_report_new_ieee.pdf](reports/final_report_new_ieee.pdf) | IEEE conference, two-column |
| [final_report_new_normal.pdf](reports/final_report_new_normal.pdf) | Plain single-column |

The v2.1 sources and world evaluated in that report are kept in `experiments/legacy_v2.1/`;
the experiment scripts still reproduce its results:

```bash
node experiments/verifyHarness.js     # determinism checks
node experiments/runExperiments.js    # full protocol (≈ 27 min); --smoke for a quick run
node experiments/makeFigures.js
node temp_report/build.js
```

## Repository layout

| Path | Contents |
|---|---|
| `index.html`, `main.js`, `core/`, `ui/` | The app: engine, settings schema, panels, camera, base map, charts |
| `simulation/` | World, vehicle, sensor, driving task, autopilot, baselines, network, trainers |
| `utils/` | Geometry, spatial index, road graph, route fields, OpenStreetMap import and map squares, place search |
| `maps/` | Place presets and the bundled Kadawatha and Colombo extracts |
| `tools/` | Map download and pretraining scripts |
| `tests/` | Dependency-free test runner and checks |
| `experiments/` | v2.1 evaluation harness, results and figures |
| `temp_report/`, `reports/` | Report sources and PDFs |
| `Docs/` | Assignment brief and milestone submissions |

## Data

Road, building and land-use data © OpenStreetMap contributors, available under the Open
Database Licence (https://www.openstreetmap.org/copyright).

Base map tiles: Humanitarian style by the Humanitarian OpenStreetMap Team (HOT), hosted by
OpenStreetMap France; © CARTO (https://carto.com/attributions) when CARTO is chosen. Place
search by Photon (komoot) and Nominatim, on OpenStreetMap data. The app shows the credit for
the tiles on screen.
