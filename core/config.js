/**
 * config.js — Every tunable in one schema.
 *
 * The Settings tab renders CONFIG_SCHEMA directly, so adding a field here
 * makes it customizable in the UI. `apply` tells the engine what a change
 * needs: live (immediate), restart (restart current run), rebuild (rebuild
 * the world from the loaded map), reload (re-import the OSM area).
 *
 * Defaults reproduce the Milestone 1 design: five 220 px beams over 90°, four
 * binary actuators, a 5-12-10-4 network of thresholded logistic units, 100
 * cars, roulette-wheel selection, progress along the road network from the
 * start, a uniform 100 px (10 m) road. Everything else is an opt-in extension.
 */

/** The vehicle's four binary actuators, in network-output order. */
const ACTUATORS = [
   { id: "forward", label: "↑", short: "FWD" },
   { id: "left", label: "←", short: "LFT" },
   { id: "right", label: "→", short: "RGT" },
   { id: "reverse", label: "↓", short: "REV" },
];

/**
 * Discrete actuator combinations, used where a single choice is needed: the
 * DQN head (one Q-value each), the autopilot teacher and keyboard driving.
 */
const DRIVE_ACTIONS = [
   { id: "FWD", label: "↑", name: "Forward", forward: true, left: false, right: false, reverse: false, throttle: 1, steer: 0 },
   { id: "FWD_L", label: "↖", name: "Forward + left", forward: true, left: true, right: false, reverse: false, throttle: 1, steer: -1 },
   { id: "FWD_R", label: "↗", name: "Forward + right", forward: true, left: false, right: true, reverse: false, throttle: 1, steer: 1 },
   { id: "COAST", label: "·", name: "Coast", forward: false, left: false, right: false, reverse: false, throttle: 0, steer: 0 },
   { id: "COAST_L", label: "←", name: "Coast + left", forward: false, left: true, right: false, reverse: false, throttle: 0, steer: -1 },
   { id: "COAST_R", label: "→", name: "Coast + right", forward: false, left: false, right: true, reverse: false, throttle: 0, steer: 1 },
   { id: "BRAKE", label: "↓", name: "Brake / reverse", forward: false, left: false, right: false, reverse: true, throttle: -1, steer: 0 },
];

const CONFIG_GROUPS = [
   { id: "map", label: "Map area" },
   { id: "world", label: "World" },
   { id: "vehicle", label: "Vehicle physics" },
   { id: "sensors", label: "Sensors (network inputs)" },
   { id: "episode", label: "Task & episode rules" },
   { id: "net", label: "Network (evolution · imitation · hybrid)" },
   { id: "evo", label: "Neuroevolution" },
   { id: "il", label: "Imitation learning (DAgger)" },
   { id: "rl", label: "Deep RL (DQN)" },
   { id: "baseline", label: "Rule-based baselines" },
   { id: "render", label: "Display" },
];

const SPAWN_OPTIONS = [
   { value: "start", label: "Start point" },
   { value: "route", label: "Random point on route" },
   { value: "anywhere", label: "Anywhere on the map" },
];
/** Hidden activations. "step" is the Milestone 1 logistic-thresholded unit (GA only). */
const NET_ACTIVATION_OPTIONS = [
   { value: "step", label: "Step (logistic > 0.5)" },
   { value: "sigmoid", label: "Sigmoid" },
   { value: "tanh", label: "tanh" },
   { value: "relu", label: "ReLU" },
   { value: "leaky_relu", label: "Leaky ReLU" },
];
const ACTIVATION_OPTIONS = NET_ACTIVATION_OPTIONS.filter((o) => o.value !== "step");

const CONFIG_SCHEMA = [
   // map
   { key: "map.radiusM", group: "map", label: "Area radius", type: "range", min: 300, max: 4000, step: 100, default: 2400, unit: "m", apply: "reload", help: "Radius of the OpenStreetMap area loaded around the chosen place. Larger areas take longer to download and build." },
   { key: "map.includeService", group: "map", label: "Include service roads", type: "toggle", default: false, apply: "reload", help: "Driveways, parking aisles and alleys." },
   { key: "map.autoExtend", group: "map", label: "Load roads as you go", type: "toggle", default: true, apply: "live", help: "Roads load in map squares of about 2.8 km, in the background: where you look when zoomed in, around the followed car, and along a trip. Squares are kept in this browser, so a place loads instantly next time (the first download needs internet)." },
   { key: "map.basemap", group: "map", label: "Base map", type: "select", options: [{ value: "carto", label: "CARTO (follows the theme)" }, { value: "osm", label: "OpenStreetMap" }, { value: "none", label: "None" }], default: "carto", apply: "live", help: "Map tiles under the roads, so you can zoom out to the whole world. They download as you look around; without internet only the loaded roads show. Until CARTO has a key, or for OpenStreetMap when the app is opened as a file, the Humanitarian map from OpenStreetMap France shows instead." },
   { key: "map.cartoKey", group: "map", label: "CARTO key", type: "text", default: "", apply: "live", help: "CARTO's base map needs a key: free for non-commercial use, sent by e-mail from carto.com/basemaps/apikey. Kept in this browser." },
   { key: "map.worldwide", group: "map", label: "Search outside Sri Lanka", type: "toggle", default: false, apply: "live", help: "Place search covers the whole world; driving side follows the country." },

   // world
   { key: "world.pixelsPerMeter", group: "world", label: "World scale", type: "range", min: 6, max: 16, step: 1, default: 10, unit: "px/m", apply: "rebuild", help: "Pixels per real-world metre." },
   { key: "world.roadWidthMode", group: "world", label: "Road width", type: "select", options: [{ value: "uniform", label: "Uniform (Milestone 1)" }, { value: "byClass", label: "By road class (OSM)" }], default: "uniform", apply: "rebuild" },
   { key: "world.roadWidthM", group: "world", label: "Uniform road width", type: "range", min: 6, max: 16, step: 0.5, default: 10, unit: "m", apply: "rebuild", help: "10 m = 100 px at the default scale." },
   { key: "world.roadWidthScale", group: "world", label: "Class width multiplier", type: "range", min: 0.7, max: 1.6, step: 0.05, default: 1, unit: "×", apply: "rebuild", help: "Only for by-class widths (primary 12 m, residential 9 m …)." },
   { key: "world.drivingSide", group: "world", label: "Driving side", type: "select", options: [{ value: "none", label: "No lanes (Milestone 1)" }, { value: "auto", label: "By country (Sri Lanka: left)" }, { value: "left", label: "Left" }, { value: "right", label: "Right" }], default: "none", apply: "restart", help: "With a side, the teacher and route guidance keep to that lane and lane markings are drawn." },
   { key: "world.speedLimits", group: "world", label: "Obey speed limits", type: "toggle", default: true, apply: "live", help: "Each road's limit is the car's top speed (it brakes down on entering a slower road): OSM maxspeed where mapped, otherwise Sri Lankan defaults (expressway 100, trunk 70, primary 60, secondary and tertiary 50, residential 40, lanes 20 km/h). Off: the car's max speed everywhere (Milestone 1)." },
   { key: "world.routeBy", group: "world", label: "Route to a destination", type: "select", options: [{ value: "time", label: "Fastest (speed limits)" }, { value: "distance", label: "Shortest" }], default: "time", apply: "restart", help: "Fastest: the quickest route at each road's speed limit, so directions take expressways and main roads where they save time, keeping to the direction of one-way roads. Shortest: the fewest metres. Without speed limits routes are always the shortest. Progress is counted in metres along the route either way; driving as far as possible (Milestone 1) is not affected." },
   { key: "world.respectOneWay", group: "world", label: "Respect one-way streets", type: "toggle", default: false, apply: "restart", help: "Route distances follow OSM oneway tags (fastest routes to a destination always do)." },
   { key: "world.maxRouteKm", group: "world", label: "Auto route length", type: "range", min: 0.3, max: 8, step: 0.1, default: 3, unit: "km", apply: "restart", help: "Upper bound for the automatically chosen destination / teacher route." },
   { key: "world.goalRadiusM", group: "world", label: "Goal radius", type: "range", min: 3, max: 30, step: 1, default: 8, unit: "m", apply: "live", help: "How close counts as arriving (destination task)." },

   // vehicle
   { key: "vehicle.maxSpeedKmh", group: "vehicle", label: "Max speed", type: "range", min: 10, max: 120, step: 5, default: 60, unit: "km/h", apply: "live", help: "Milestone 1: 60 km/h. Used when speed limits are off; with them on, each road's limit is the top speed (100 km/h on expressways)." },
   { key: "vehicle.accelMps2", group: "vehicle", label: "Acceleration", type: "range", min: 1, max: 10, step: 0.5, default: 4, unit: "m/s²", apply: "live" },
   { key: "vehicle.brakeMps2", group: "vehicle", label: "Braking", type: "range", min: 2, max: 12, step: 0.5, default: 7, unit: "m/s²", apply: "live" },
   { key: "vehicle.dragMps2", group: "vehicle", label: "Rolling drag", type: "range", min: 0.2, max: 3, step: 0.1, default: 0.8, unit: "m/s²", apply: "live" },
   { key: "vehicle.turnRateDegS", group: "vehicle", label: "Turn rate", type: "range", min: 45, max: 240, step: 5, default: 150, unit: "°/s", apply: "live" },
   { key: "vehicle.maxReverseKmh", group: "vehicle", label: "Max reverse speed", type: "range", min: 0, max: 30, step: 1, default: 15, unit: "km/h", apply: "live" },
   { key: "vehicle.lengthM", group: "vehicle", label: "Car length", type: "range", min: 3, max: 6, step: 0.1, default: 5, unit: "m", apply: "restart", help: "5 m × 3 m = the original 50 × 30 px car." },
   { key: "vehicle.widthM", group: "vehicle", label: "Car width", type: "range", min: 1.5, max: 3.2, step: 0.1, default: 3, unit: "m", apply: "restart" },

   // sensors
   { key: "sensors.rays", group: "sensors", label: "LiDAR beams", type: "range", min: 3, max: 21, step: 1, default: 5, apply: "restart", help: "Milestone 1: five beams. Changing it keeps the learned weights: beams pair up by angle." },
   { key: "sensors.spreadDeg", group: "sensors", label: "LiDAR spread", type: "range", min: 30, max: 300, step: 10, default: 90, unit: "°", apply: "restart" },
   { key: "sensors.rangeM", group: "sensors", label: "LiDAR range", type: "range", min: 5, max: 60, step: 1, default: 22, unit: "m", apply: "restart", help: "22 m = 220 px at the default scale." },
   { key: "sensors.speed", group: "sensors", label: "Speed input (extension)", type: "toggle", default: false, apply: "restart" },
   { key: "sensors.guidance", group: "sensors", label: "Navigation input (extension)", type: "select", options: [{ value: "none", label: "None (Milestone 1)" }, { value: "route", label: "Best route, turn by turn" }, { value: "compass", label: "Compass to destination (find own way)" }], default: "none", apply: "restart", help: "Route: direction of the shortest route ahead (sin, cos) and its sharpest turn in the next 40 m or 3 s (turn ahead). Directions switch it on with the speed input. Compass: bearing and distance to the destination only, so each car finds its own route." },
   { key: "sensors.lookaheadM", group: "sensors", label: "Guidance look-ahead", type: "range", min: 5, max: 40, step: 1, default: 15, unit: "m", apply: "live" },

   // task & episode
   { key: "episode.task", group: "episode", label: "Task", type: "select", options: [{ value: "explore", label: "Drive as far as possible (Milestone 1)" }, { value: "destination", label: "Reach a destination (extension)" }], default: "explore", apply: "restart", help: "Explore scores progress along the road network from the start node." },
   { key: "episode.maxSeconds", group: "episode", label: "Time limit", type: "range", min: 0, max: 600, step: 10, default: 0, unit: "s", apply: "live", help: "0 = unlimited: cars drive until they crash, stall or run out of road. Simulated seconds." },
   { key: "episode.stallSeconds", group: "episode", label: "Stall window", type: "range", min: 0.5, max: 10, step: 0.5, default: 2, unit: "s", apply: "live", help: "A run ends when the car drives less than the minimum over this window (it has stopped), or finds no new ground for 20 s." },
   { key: "episode.minProgressM", group: "episode", label: "Min distance per window", type: "range", min: 0.5, max: 20, step: 0.5, default: 1.5, unit: "m", apply: "live" },
   { key: "episode.maxReverseSeconds", group: "episode", label: "Max reversing", type: "range", min: 0.1, max: 5, step: 0.05, default: 0.35, unit: "s", apply: "live" },
   { key: "episode.recovery", group: "episode", label: "Missed-turn recovery", type: "toggle", default: false, apply: "live", help: "Off (Milestone 1): going the wrong way or reversing ends the run. On: cars may reverse and turn around for up to 3 s, and a run only ends if the car stops or gains no new progress for 20 s." },
   { key: "episode.oscillation", group: "episode", label: "End on speed oscillation", type: "toggle", default: true, apply: "live", help: "Forward/back flip-flopping (4+ direction changes within 3 s) ends the run." },
   { key: "episode.controlInterval", group: "episode", label: "Decision interval", type: "range", min: 1, max: 6, step: 1, default: 1, unit: "frames", apply: "restart", help: "Networks and baselines act every N frames." },
   { key: "episode.spawnMode", group: "episode", label: "Spawn (evolution & showcase)", type: "select", options: SPAWN_OPTIONS, default: "start", apply: "restart" },
   { key: "episode.goalMode", group: "episode", label: "Route each generation", type: "select", options: [{ value: "fixed", label: "Same route (Milestone 1)" }, { value: "random", label: "New route" }, { value: "both", label: "New start and destination" }], default: "fixed", apply: "restart", help: "Neuroevolution and hybrid. A new route every generation trains cars that generalise instead of memorising one road: when driving as far as possible it moves the start, with a destination it picks a new destination (or both)." },

   // network (evolution / imitation / hybrid)
   { key: "net.hidden", group: "net", label: "Hidden layers", type: "text", format: "layers", default: "12,10", apply: "restart", help: "Comma-separated neuron counts. 12,10 gives the Milestone 1 5-12-10-4 network (246 parameters)." },
   { key: "net.activation", group: "net", label: "Hidden activation", type: "select", options: NET_ACTIVATION_OPTIONS, default: "step", apply: "restart", help: "Step is not differentiable, so imitation and hybrid training use sigmoid in its place." },

   // evolution
   { key: "evo.population", group: "evo", label: "Population", type: "range", min: 10, max: 300, step: 10, default: 100, apply: "restart" },
   { key: "evo.selection", group: "evo", label: "Selection", type: "select", options: [{ value: "roulette", label: "Roulette wheel + crossover" }, { value: "tournament", label: "Tournament + crossover" }, { value: "clone", label: "Clone best + mutate (prototype)" }], default: "roulette", apply: "live" },
   { key: "evo.eliteCount", group: "evo", label: "Elites kept", type: "range", min: 0, max: 20, step: 1, default: 2, apply: "live" },
   { key: "evo.tournamentSize", group: "evo", label: "Tournament size", type: "range", min: 2, max: 10, step: 1, default: 3, apply: "live" },
   { key: "evo.crossoverRate", group: "evo", label: "Crossover rate", type: "range", min: 0, max: 1, step: 0.05, default: 0.7, apply: "live" },
   { key: "evo.mutationRate", group: "evo", label: "Mutation rate (per weight)", type: "range", min: 0.005, max: 0.5, step: 0.005, default: 0.1, apply: "live" },
   { key: "evo.mutationSigma", group: "evo", label: "Mutation strength σ", type: "range", min: 0.01, max: 1.5, step: 0.01, default: 0.3, apply: "live" },
   { key: "evo.adaptive", group: "evo", label: "Adaptive mutation", type: "toggle", default: true, apply: "live", help: "Raise σ when progress stalls, reset on improvement." },
   { key: "evo.speedReward", group: "evo", label: "Reward speed", type: "range", min: 0, max: 1, step: 0.05, default: 0, apply: "live", help: "0 = distance only (Milestone 1). Higher values also reward a higher average speed, so cars learn when to speed up and slow down (turn on the speed input too)." },
   { key: "evo.goalBonus", group: "evo", label: "Arrival bonus", type: "range", min: 0, max: 2000, step: 50, default: 300, unit: "m", apply: "live", help: "Destination task only." },

   // imitation
   { key: "il.teacher", group: "il", label: "Demonstrations from", type: "select", options: [{ value: "fsm", label: "Rule-based FSM (sees the same beams)" }, { value: "autopilot", label: "Autopilot (map-aware; give the net speed + route inputs)" }, { value: "human", label: "Me (keyboard)" }], default: "fsm", apply: "restart", help: "A teacher that sees only what the student sees can be copied exactly; the map-aware autopilot drives better but needs the speed and route inputs to be learnable." },
   { key: "il.agents", group: "il", label: "Parallel drivers", type: "range", min: 1, max: 48, step: 1, default: 12, apply: "restart" },
   { key: "il.iterations", group: "il", label: "DAgger iterations", type: "range", min: 1, max: 20, step: 1, default: 5, apply: "live" },
   { key: "il.samplesPerIter", group: "il", label: "Samples per iteration", type: "range", min: 500, max: 30000, step: 500, default: 6000, apply: "live" },
   { key: "il.betaStart", group: "il", label: "Teacher share β (start)", type: "range", min: 0, max: 1, step: 0.05, default: 1, apply: "live" },
   { key: "il.betaDecay", group: "il", label: "β decay per iteration", type: "range", min: 0, max: 1, step: 0.05, default: 0.5, apply: "live" },
   { key: "il.epochs", group: "il", label: "Epochs per iteration", type: "range", min: 1, max: 20, step: 1, default: 4, apply: "live" },
   { key: "il.batchSize", group: "il", label: "Batch size", type: "range", min: 16, max: 512, step: 16, default: 128, apply: "live" },
   { key: "il.learningRate", group: "il", label: "Learning rate", type: "range", min: 0.0001, max: 0.01, step: 0.0001, default: 0.002, apply: "live" },
   { key: "il.maxDataset", group: "il", label: "Dataset cap", type: "range", min: 10000, max: 400000, step: 10000, default: 150000, apply: "live" },
   { key: "il.classWeighting", group: "il", label: "Balance actuator labels", type: "toggle", default: true, apply: "live" },
   { key: "il.spawnMode", group: "il", label: "Spawn", type: "select", options: SPAWN_OPTIONS, default: "route", apply: "restart" },

   // deep RL
   { key: "rl.agents", group: "rl", label: "Parallel actors", type: "range", min: 1, max: 64, step: 1, default: 16, apply: "restart" },
   { key: "rl.hidden", group: "rl", label: "Hidden layers", type: "text", format: "layers", default: "64,64", apply: "restart" },
   { key: "rl.activation", group: "rl", label: "Hidden activation", type: "select", options: ACTIVATION_OPTIONS, default: "relu", apply: "restart" },
   { key: "rl.actionRepeat", group: "rl", label: "Action repeat", type: "range", min: 1, max: 8, step: 1, default: 3, unit: "frames", apply: "restart", help: "Each chosen actuator combination is held for N frames." },
   { key: "rl.gamma", group: "rl", label: "Discount γ", type: "range", min: 0.8, max: 0.999, step: 0.001, default: 0.98, apply: "live" },
   { key: "rl.learningRate", group: "rl", label: "Learning rate", type: "range", min: 0.00005, max: 0.005, step: 0.00005, default: 0.0005, apply: "live" },
   { key: "rl.batchSize", group: "rl", label: "Batch size", type: "range", min: 16, max: 256, step: 16, default: 64, apply: "live" },
   { key: "rl.replaySize", group: "rl", label: "Replay buffer", type: "range", min: 5000, max: 300000, step: 5000, default: 100000, apply: "restart" },
   { key: "rl.warmup", group: "rl", label: "Warm-up transitions", type: "range", min: 100, max: 20000, step: 100, default: 2000, apply: "live" },
   { key: "rl.trainEvery", group: "rl", label: "Transitions per update", type: "range", min: 1, max: 16, step: 1, default: 2, apply: "live" },
   { key: "rl.targetSync", group: "rl", label: "Target sync every", type: "range", min: 100, max: 10000, step: 100, default: 1000, unit: "updates", apply: "live" },
   { key: "rl.epsStart", group: "rl", label: "ε start", type: "range", min: 0, max: 1, step: 0.01, default: 1, apply: "live" },
   { key: "rl.epsEnd", group: "rl", label: "ε end", type: "range", min: 0, max: 0.5, step: 0.01, default: 0.05, apply: "live" },
   { key: "rl.epsDecaySteps", group: "rl", label: "ε decay", type: "range", min: 1000, max: 500000, step: 1000, default: 60000, unit: "decisions", apply: "live" },
   { key: "rl.rewardScaleM", group: "rl", label: "Reward per", type: "range", min: 1, max: 20, step: 1, default: 5, unit: "m progress", apply: "live" },
   { key: "rl.spawnMode", group: "rl", label: "Spawn", type: "select", options: SPAWN_OPTIONS, default: "route", apply: "restart" },

   // rule-based baselines (Milestone 1; grid-tuned on v3 validation poses, experiments/v3 V1)
   { key: "baseline.fsmBlock", group: "baseline", label: "FSM: turn when centre beam >", type: "range", min: 0.05, max: 0.95, step: 0.05, default: 0.55, apply: "live" },
   { key: "baseline.fsmBrake", group: "baseline", label: "FSM: release throttle when centre >", type: "range", min: 0.05, max: 0.99, step: 0.01, default: 0.75, apply: "live" },
   { key: "baseline.fsmAsymmetry", group: "baseline", label: "FSM: left/right asymmetry", type: "range", min: 0, max: 1, step: 0.05, default: 0.5, apply: "live" },
   { key: "baseline.pidKp", group: "baseline", label: "PID: gain Kp", type: "range", min: 0.1, max: 12, step: 0.1, default: 8, apply: "live" },
   { key: "baseline.pidDeadband", group: "baseline", label: "PID: dead-band", type: "range", min: 0, max: 0.5, step: 0.01, default: 0.05, apply: "live" },
   { key: "baseline.pidBrake", group: "baseline", label: "PID: release throttle when centre >", type: "range", min: 0.05, max: 0.99, step: 0.01, default: 0.75, apply: "live" },

   // display
   { key: "render.theme", group: "render", label: "Theme", type: "select", options: [{ value: "light", label: "Light (map)" }, { value: "dark", label: "Dark" }], default: "light", apply: "live" },
   { key: "render.buildings3d", group: "render", label: "3D buildings", type: "toggle", default: false, apply: "live" },
   { key: "render.showLabels", group: "render", label: "Street names", type: "toggle", default: true, apply: "live" },
   { key: "render.showSensors", group: "render", label: "LiDAR beams", type: "toggle", default: true, apply: "live" },
   { key: "render.showRoute", group: "render", label: "Route line", type: "toggle", default: true, apply: "live" },
   { key: "render.showDead", group: "render", label: "Crashed cars", type: "toggle", default: true, apply: "live" },
   { key: "render.showBorders", group: "render", label: "Collision borders", type: "toggle", default: false, apply: "live" },
   { key: "render.showCrashes", group: "render", label: "Crash map", type: "toggle", default: true, apply: "live", help: "Red marks where runs ended in a collision." },
   { key: "render.showBoundary", group: "render", label: "Edge of loaded area", type: "toggle", default: true, apply: "live" },
];

const Config = {
   STORAGE_KEY: "nnac.config.v7",

   field(key) {
      return CONFIG_SCHEMA.find((f) => f.key === key) || null;
   },

   get(cfg, key) {
      return key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), cfg);
   },

   /** Coerce + clamp `value` for `key`, store it, and return the stored value. */
   set(cfg, key, value) {
      const f = Config.field(key);
      const v = f ? Config.coerce(f, value) : value;
      const parts = key.split(".");
      let o = cfg;
      for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
      o[parts[parts.length - 1]] = v;
      return v;
   },

   coerce(f, value) {
      switch (f.type) {
         case "range":
         case "number": {
            const n = Number(value);
            if (!Number.isFinite(n)) return f.default;
            return Math.min(f.max ?? n, Math.max(f.min ?? n, n));
         }
         case "toggle":
            return value === true || value === "true" || value === 1;
         case "select":
            return f.options.some((o) => o.value === value) ? value : f.default;
         case "text":
            if (f.format === "layers") return Config.parseLayers(value) ? String(value).replace(/\s+/g, "") : f.default;
            return String(value ?? f.default);
         default:
            return value;
      }
   },

   /** "32, 24" -> [32, 24]; null when invalid (1–6 layers of 1–256 neurons). */
   parseLayers(value) {
      const s = String(value ?? "").trim();
      if (!/^\d+(\s*,\s*\d+)*$/.test(s)) return null;
      const out = s.split(",").map((x) => parseInt(x, 10));
      return out.length <= 6 && out.every((n) => n >= 1 && n <= 256) ? out : null;
   },

   defaults() {
      const cfg = {};
      for (const f of CONFIG_SCHEMA) Config.set(cfg, f.key, f.default);
      return cfg;
   },

   /** Fill missing keys with defaults and coerce every known key. */
   validate(cfg) {
      const out = Config.defaults();
      for (const f of CONFIG_SCHEMA) {
         const v = Config.get(cfg || {}, f.key);
         if (v !== undefined) Config.set(out, f.key, v);
      }
      return out;
   },

   load() {
      try {
         const raw = localStorage.getItem(Config.STORAGE_KEY);
         const cfg = Config.validate(raw ? JSON.parse(raw) : null);
         // Baseline settings still at the old defaults (from v2.1's grid search, made with
         // PID's steering sign inverted) move to the values tuned on v3's validation poses.
         const b = cfg.baseline, d = Config.defaults().baseline;
         if (b.fsmBlock === 0.35 && b.fsmBrake === 0.75 && b.fsmAsymmetry === 0.25) Object.assign(b, { fsmBlock: d.fsmBlock, fsmBrake: d.fsmBrake, fsmAsymmetry: d.fsmAsymmetry });
         if (b.pidKp === 0.8 && b.pidDeadband === 0.15 && b.pidBrake === 0.95) Object.assign(b, { pidKp: d.pidKp, pidDeadband: d.pidDeadband, pidBrake: d.pidBrake });
         return cfg;
      } catch {
         return Config.defaults();
      }
   },

   save(cfg) {
      try {
         localStorage.setItem(Config.STORAGE_KEY, JSON.stringify(cfg));
         return true;
      } catch {
         return false;
      }
   },
};
